// The native kernel behind the names the engine already uses. The engine was written against the replicad
// library (OpenCASCADE compiled to WebAssembly); this module offers the same calls, as far as Mill uses them,
// on top of the native add-on (native/src), so that one engine runs on either kernel.
//
// Shapes are objects of the add-on, freed by the JavaScript collector: delete() is accepted and does nothing.
import type { V2, V3 } from "../model.ts";

/** The functions of the add-on (native/src/*.cpp). */
export type Addon = Record<string, (...args: any[]) => any>;

type Handle = object;
const point = (p: V3) => ({ x: p[0], y: p[1], z: p[2], delete() {} });
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => {
  const n = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};
const asV3 = (p: any): V3 => (Array.isArray(p) ? [p[0], p[1], p[2] ?? 0] : [p.x, p.y, p.z]);

/** The 3 x 4 matrix (row by row) of a turn by `deg` about the line through `o` along `axis`. */
function turnMatrix(deg: number, o: V3, axis: V3): number[] {
  const [x, y, z] = unit(axis);
  const t = (deg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const C = 1 - c;
  const r = [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C];
  const tr = [o[0] - (r[0] * o[0] + r[1] * o[1] + r[2] * o[2]), o[1] - (r[3] * o[0] + r[4] * o[1] + r[5] * o[2]), o[2] - (r[6] * o[0] + r[7] * o[1] + r[8] * o[2])];
  return [r[0], r[1], r[2], tr[0], r[3], r[4], r[5], tr[1], r[6], r[7], r[8], tr[2]];
}

/** False in a helper kernel, which meshes one face at a time (see native/src/mesh.cpp). */
let meshInParallel = true;
export function setMeshInParallel(on: boolean): void {
  meshInParallel = on;
}

export function makeNative(k: Addon) {
  class Plane {
    origin: V3;
    xDir: V3;
    yDir: V3;
    zDir: V3;
    constructor(origin: V3, xDirection: V3 = [1, 0, 0], normal: V3 = [0, 0, 1]) {
      this.origin = [...origin] as V3;
      this.zDir = unit(normal);
      this.xDir = unit(xDirection);
      this.yDir = unit(cross(this.zDir, this.xDir));
    }
    delete(): void {}
  }

  class Shape {
    wrapped: Handle;
    private _kind?: string;
    // Measures that take a pass over the geometry are worked out once for a shape (a shape never changes).
    private _props?: { area: number; center: V3 };
    private _vol?: { volume: number; center: V3 };
    get faceProps(): { area: number; center: V3 } {
      return (this._props ??= k.faceProps(this.wrapped));
    }
    get volumeProps(): { volume: number; center: V3 } {
      return (this._vol ??= k.volumeProps(this.wrapped));
    }
    constructor(wrapped: Handle) {
      this.wrapped = wrapped;
    }
    get kind(): string {
      return (this._kind ??= k.kind(this.wrapped));
    }
    get hashCode(): number {
      return k.hash(this.wrapped);
    }
    private subs(kind: string): Shape[] {
      return (k.sub(this.wrapped, kind) as Handle[]).map((h) => new Shape(h));
    }
    get faces(): Shape[] {
      return this.subs("face");
    }
    get edges(): Shape[] {
      return this.subs("edge");
    }
    get wires(): Shape[] {
      return this.subs("wire");
    }
    get vertices(): Shape[] {
      return this.subs("vertex");
    }
    get geomType(): string {
      return this.kind === "face" ? k.surfaceType(this.wrapped) : k.curveType(this.wrapped);
    }
    get center() {
      return point(this.kind === "face" ? this.faceProps.center : this.volumeProps.center);
    }
    normalAt(at?: any) {
      return point(at ? k.faceNormal(this.wrapped, asV3(at)) : k.faceNormal(this.wrapped));
    }
    get area(): number {
      return this.kind === "face" ? this.faceProps.area : k.area(this.wrapped);
    }
    get length(): number {
      return k.edgeLength(this.wrapped);
    }
    get startPoint() {
      return point(k.edgeAt(this.wrapped, 0).p);
    }
    get endPoint() {
      return point(k.edgeAt(this.wrapped, 1).p);
    }
    pointAt(t = 0.5) {
      return point(k.edgeAt(this.wrapped, t).p);
    }
    tangentAt(t = 0.5) {
      return point(k.edgeAt(this.wrapped, t).d);
    }
    /** The box of an imported solid among many: may be a little large around free-form faces, and comes much sooner. */
    get quickBox() {
      return { bounds: k.bbox(this.wrapped, true) as [V3, V3] };
    }
    get boundingBox() {
      const bounds = k.bbox(this.wrapped) as [V3, V3];
      return { bounds, center: [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2, (bounds[0][2] + bounds[1][2]) / 2] as V3 };
    }
    clone(): Shape {
      const c = new Shape(k.copy(this.wrapped));
      // The copy has the same geometry, so the same measures.
      c._props = this._props;
      c._vol = this._vol;
      return c;
    }
    /** The shape in the kernel's own text form (far quicker to read back than STEP). */
    serialize(): string {
      return k.writeBrep(this.wrapped);
    }
    delete(): void {}
    isSame(other: Shape): boolean {
      return k.same(this.wrapped, other.wrapped);
    }
    mesh(opts: { tolerance?: number; angularTolerance?: number } = {}) {
      return k.mesh(this.wrapped, opts.tolerance ?? 1e-3, opts.angularTolerance ?? 0.1, meshInParallel);
    }
    meshEdges(opts: { tolerance?: number; angularTolerance?: number } = {}) {
      return k.meshEdges(this.wrapped, opts.tolerance ?? 1e-3, opts.angularTolerance ?? 0.1);
    }
    simplify(): Shape {
      return new Shape(k.unify(this.wrapped));
    }
    fuse(other: Shape): Shape {
      return new Shape(k.boolean(this.wrapped, other.wrapped, "fuse", true));
    }
    cut(other: Shape): Shape {
      return new Shape(k.boolean(this.wrapped, other.wrapped, "cut", true));
    }
    intersect(other: Shape): Shape {
      return new Shape(k.boolean(this.wrapped, other.wrapped, "common", true));
    }
    translate(x: number | V3, y = 0, z = 0): Shape {
      const v: V3 = Array.isArray(x) ? x : [x, y, z];
      return new Shape(k.transform(this.wrapped, [1, 0, 0, v[0], 0, 1, 0, v[1], 0, 0, 1, v[2]]));
    }
    rotate(deg: number, position: V3 = [0, 0, 0], direction: V3 = [0, 0, 1]): Shape {
      return new Shape(k.transform(this.wrapped, turnMatrix(deg, position, direction)));
    }
    /** Mirror in the plane through `origin` (the origin of the plane by default) with the normal of `plane`. */
    mirror(plane: Plane, origin?: V3): Shape {
      const n = plane.zDir;
      const o = origin ?? plane.origin;
      const d = 2 * (n[0] * o[0] + n[1] * o[1] + n[2] * o[2]);
      const m = [1 - 2 * n[0] * n[0], -2 * n[0] * n[1], -2 * n[0] * n[2], d * n[0], -2 * n[1] * n[0], 1 - 2 * n[1] * n[1], -2 * n[1] * n[2], d * n[1], -2 * n[2] * n[0], -2 * n[2] * n[1], 1 - 2 * n[2] * n[2], d * n[2]];
      return new Shape(k.transform(this.wrapped, m));
    }
    scale(s: number, center: V3 = [0, 0, 0]): Shape {
      return new Shape(k.transform(this.wrapped, [s, 0, 0, center[0] * (1 - s), 0, s, 0, center[1] * (1 - s), 0, 0, s, center[2] * (1 - s)]));
    }
    blobSTEP(): Blob {
      return new Blob([k.writeStep(this.wrapped)], { type: "application/STEP" });
    }
    /** Binary STL from the triangles of the shape. */
    blobSTL(opts: { tolerance?: number; angularTolerance?: number } = {}): Blob {
      const m = this.mesh(opts);
      const n = m.triangles.length / 3;
      const buf = new ArrayBuffer(84 + 50 * n);
      const dv = new DataView(buf);
      dv.setUint32(80, n, true);
      const v = m.vertices as Float32Array;
      for (let t = 0; t < n; t++) {
        const [a, b, c] = [m.triangles[3 * t] * 3, m.triangles[3 * t + 1] * 3, m.triangles[3 * t + 2] * 3];
        const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
        const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
        const nn = unit([uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx]);
        const o = 84 + 50 * t;
        nn.forEach((q, i) => dv.setFloat32(o + 4 * i, q, true));
        [a, b, c].forEach((p, j) => {
          for (let i = 0; i < 3; i++) dv.setFloat32(o + 12 + 12 * j + 4 * i, v[p + i], true);
        });
      }
      return new Blob([buf], { type: "model/stl" });
    }
  }

  // ---------- flat drawings ----------
  // A drawing is one or more flat faces in the XY plane. Shapes drawn inside each other are joined and cut in
  // the plane, and the drawing is then laid on a plane in space.

  type Seg = ["l", V3, V3] | ["a", V3, V3, V3] | ["c", V3, V3, number] | ["b", number, V3[], number[] | null, number[], number[]];
  const p3 = (p: V2 | number[]): V3 => [p[0], p[1], 0];

  class Drawing {
    shape: Handle;
    constructor(shape: Handle) {
      this.shape = shape;
    }
    translate(x: number | V2, y = 0): Drawing {
      const v = Array.isArray(x) ? x : [x, y];
      return new Drawing(k.transform(this.shape, [1, 0, 0, v[0], 0, 1, 0, v[1], 0, 0, 1, 0]));
    }
    rotate(deg: number, center: V2 = [0, 0]): Drawing {
      return new Drawing(k.transform(this.shape, turnMatrix(deg, [center[0], center[1], 0], [0, 0, 1])));
    }
    // The merge of same-domain edges is left off in the plane: it joins the pieces of a B-spline outline (an ellipse)
    // into one curve that it approximates, and the face then measures 6e-4 too large. WebAssembly does not merge either.
    fuse(other: Drawing): Drawing {
      return new Drawing(k.boolean(this.shape, other.shape, "fuse", false));
    }
    cut(other: Drawing): Drawing {
      return new Drawing(k.boolean(this.shape, other.shape, "cut", false));
    }
    sketchOnPlane(plane: Plane): Sketches {
      const { xDir: x, yDir: y, zDir: z, origin: o } = plane;
      return new Sketches(k.transform(this.shape, [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2]]), plane);
    }
    delete(): void {}
  }

  /** A drawing on a plane in space: the faces, ready to be made into solids. */
  class Sketches {
    shape: Handle;
    plane: Plane;
    constructor(shape: Handle, plane: Plane) {
      this.shape = shape;
      this.plane = plane;
    }
    /** One sketch for each separate face. */
    get sketches(): Sketches[] {
      return (k.sub(this.shape, "face") as Handle[]).map((f) => new Sketches(f, this.plane));
    }
    /** The outer boundary (of the first face). */
    get wire(): Shape {
      const face = k.kind(this.shape) === "face" ? this.shape : (k.sub(this.shape, "face") as Handle[])[0];
      return new Shape(k.outerWire(face));
    }
    face(): Shape {
      return new Shape(k.kind(this.shape) === "face" ? this.shape : (k.sub(this.shape, "face") as Handle[])[0]);
    }
    /** Along the normal of the plane, or along `extrusionDirection` (any length: it is made a unit vector). */
    extrude(distance: number, opts: { extrusionDirection?: V3 } = {}): Shape {
      let n = this.plane.zDir;
      const d = opts.extrusionDirection;
      if (d && Math.hypot(...d) > 0) n = [d[0] / Math.hypot(...d), d[1] / Math.hypot(...d), d[2] / Math.hypot(...d)];
      return new Shape(k.prism(this.shape, [n[0] * distance, n[1] * distance, n[2] * distance]));
    }
    revolve(axis?: V3, config: { origin?: V3; angle?: number } = {}): Shape {
      return new Shape(k.revolve(this.shape, config.origin ?? this.plane.origin, axis ?? [0, 0, 1], config.angle ?? 360));
    }
    delete(): void {}
  }

  class Pen {
    private segs: Seg[] = [];
    private first: V3;
    private at: V3;
    constructor(start: V2) {
      this.first = this.at = p3(start);
    }
    lineTo(p: V2): Pen {
      const b = p3(p);
      this.segs.push(["l", this.at, b]);
      this.at = b;
      return this;
    }
    threePointsArcTo(end: V2, mid: V2): Pen {
      const b = p3(end);
      this.segs.push(["a", this.at, p3(mid), b]);
      this.at = b;
      return this;
    }
    /** An exact B-spline from where the pen stands to its last pole. */
    bsplineTo(bs: { degree: number; poles: V2[]; weights?: number[]; knots: number[]; mults: number[] }): Pen {
      const poles = bs.poles.map(p3);
      this.segs.push(["b", bs.degree, poles, bs.weights ?? null, bs.knots, bs.mults]);
      this.at = poles[poles.length - 1];
      return this;
    }
    close(): Drawing {
      if (Math.hypot(this.at[0] - this.first[0], this.at[1] - this.first[1]) > 1e-9) this.segs.push(["l", this.at, this.first]);
      return new Drawing(k.face(k.wire(this.segs)));
    }
  }

  const drawCircle = (r: number): Drawing => new Drawing(k.face(k.wire([["c", [0, 0, 0], [0, 0, 1], r]])));
  const drawRectangle = (w: number, h: number): Drawing => new Pen([-w / 2, -h / 2]).lineTo([w / 2, -h / 2]).lineTo([w / 2, h / 2]).lineTo([-w / 2, h / 2]).close();
  /** A rectangle about the origin with rounded corners, drawn counterclockwise from the bottom edge. */
  function drawRoundedRectangle(w: number, h: number, r: number): Drawing {
    const rr = Math.min(r, w / 2, h / 2);
    if (!(rr > 1e-9)) return drawRectangle(w, h);
    const [x, y] = [w / 2, h / 2];
    const q = rr * (1 - Math.SQRT1_2); // from a corner to the middle of its arc, along each axis
    const pen = new Pen([-x + rr, -y]);
    if (w - 2 * rr > 1e-9) pen.lineTo([x - rr, -y]);
    pen.threePointsArcTo([x, -y + rr], [x - q, -y + q]);
    if (h - 2 * rr > 1e-9) pen.lineTo([x, y - rr]);
    pen.threePointsArcTo([x - rr, y], [x - q, y - q]);
    if (w - 2 * rr > 1e-9) pen.lineTo([-x + rr, y]);
    pen.threePointsArcTo([-x, y - rr], [-x + q, y - q]);
    if (h - 2 * rr > 1e-9) pen.lineTo([-x, -y + rr]);
    pen.threePointsArcTo([-x + rr, -y], [-x + q, -y + q]);
    return pen.close();
  }

  // ---------- flat views ----------
  const VIEWS: Record<string, { dir: V3; xAxis: V3 }> = {
    XY: { dir: [0, 0, 1], xAxis: [1, 0, 0] },
    XZ: { dir: [0, -1, 0], xAxis: [1, 0, 0] },
    YZ: { dir: [1, 0, 0], xAxis: [0, 1, 0] },
    front: { dir: [0, -1, 0], xAxis: [1, 0, 0] },
    back: { dir: [0, 1, 0], xAxis: [-1, 0, 0] },
    right: { dir: [-1, 0, 0], xAxis: [0, -1, 0] },
    left: { dir: [1, 0, 0], xAxis: [0, 1, 0] },
    bottom: { dir: [0, 0, 1], xAxis: [1, 0, 0] },
    top: { dir: [0, 0, -1], xAxis: [1, 0, 0] },
  };
  class ProjectionCamera {
    position: V3;
    direction: V3;
    xAxis: V3;
    constructor(position: V3 = [0, 0, 0], direction: V3 = [0, 0, 1], xAxis?: V3) {
      this.position = position;
      this.direction = direction;
      // With no x axis given: square to the view direction and to Z (or to Y, looking along Z).
      let x = xAxis ?? cross([0, 0, 1], direction);
      if (Math.hypot(x[0], x[1], x[2]) < 1e-12) x = cross([0, 1, 0], direction);
      this.xAxis = unit(x);
    }
    delete(): void {}
  }
  /** The projected curves in the form the drawing code reads: curves with end points and a value at a parameter from 0 to 1. */
  const curvesOf = (list: { type: string; pts: Float64Array }[]) => ({
    curves: list.map((c) => {
      const n = c.pts.length / 2 - 1;
      const at = (t: number): V2 => {
        const i = Math.max(0, Math.min(n, Math.round(t * n)));
        return [c.pts[2 * i], c.pts[2 * i + 1]];
      };
      return { geomType: c.type, firstPoint: at(0), lastPoint: at(1), firstParameter: 0, lastParameter: 1, value: at };
    }),
  });
  function drawProjection(shape: Shape, view: string | ProjectionCamera = "front") {
    const cam = view instanceof ProjectionCamera ? view : new ProjectionCamera([0, 0, 0], VIEWS[view].dir, VIEWS[view].xAxis);
    const r = k.project(shape.wrapped, cam.position, cam.direction, cam.xAxis);
    return { visible: curvesOf(r.visible), hidden: curvesOf(r.hidden) };
  }

  /**
   * The edges as seen along a view, found on a mesh of the shape with the given deflection (mm): straight pieces, four
   * numbers (x1, y1, x2, y2) to a piece. Far faster than drawProjection on a large shape such as a whole assembly.
   * `smooth` adds the edges between faces that meet tangent; `hidden` the hidden pieces.
   */
  function drawProjectionPoly(shape: Shape, view: string | ProjectionCamera, deflection: number, opts: { hidden?: boolean; smooth?: boolean } = {}) {
    const cam = view instanceof ProjectionCamera ? view : new ProjectionCamera([0, 0, 0], VIEWS[view].dir, VIEWS[view].xAxis);
    return k.projectPoly(shape.wrapped, cam.position, cam.direction, cam.xAxis, deflection, !!opts.hidden, opts.smooth !== false) as { visible: Float64Array; hidden: Float64Array };
  }

  const handleOf = (s: any): Handle => (s instanceof Shape ? s.wrapped : s instanceof Sketches || s instanceof Drawing ? s.shape : s);
  const cast = (s: any): Shape => (s instanceof Shape ? s : new Shape(handleOf(s)));
  const SOLID_KINDS = new Set(["solid", "compound", "compsolid", "shell"]);

  return {
    native: true,
    Plane,
    Shape,
    draw: (start: V2 = [0, 0]) => new Pen(start),
    drawCircle,
    drawRectangle,
    drawRoundedRectangle,
    cast,
    isShape3D: (s: any): boolean => s instanceof Shape && SOLID_KINDS.has(s.kind),
    iterTopo: (wrapped: Handle, kind: string): Handle[] => k.sub(wrapped, kind),
    measureVolume: (s: Shape): number => (SOLID_KINDS.has(s.kind) ? s.volumeProps.volume : k.volume(s.wrapped)),
    measureArea: (s: Shape): number => s.area,
    measureShapeVolumeProperties: (s: Shape) => {
      const p = s.volumeProps;
      return { volume: p.volume, centerOfMass: p.center as V3, delete() {} };
    },
    deserializeShape: (text: string): Shape => new Shape(k.readBrep(text)),
    makeCompound: (shapes: Shape[]): Shape => new Shape(k.compound(shapes.map((s) => s.wrapped))),
    makeSolid: (faces: Shape[]): Shape => new Shape(k.solidOf(faces.map((f) => f.wrapped))),
    makeLine: (a: V3, b: V3): Shape => new Shape(k.wire([["l", a, b]])),
    makeThreePointArc: (a: V3, m: V3, b: V3): Shape => new Shape(k.wire([["a", a, m, b]])),
    assembleWire: (parts: Shape[]): Shape => new Shape(k.wireOf(parts.map((p) => p.wrapped))),
    makeBox: (a: V3, b: V3): Shape => {
      const lo: V3 = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])];
      const box = k.box(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), Math.abs(b[2] - a[2]));
      return new Shape(k.transform(box, [1, 0, 0, lo[0], 0, 1, 0, lo[1], 0, 0, 1, lo[2]]));
    },
    loft: (wires: Shape[], config: { ruled?: boolean } = {}): Shape => new Shape(k.loft(wires.map((w) => w.wrapped), !!config.ruled)),
    importSTEP: async (blob: Blob): Promise<Shape> => new Shape(k.readStep(await blob.text())),
    // The desktop app reads a STEP file of any size from disk, and keeps part geometry in a cache of binary files.
    importSTEPFile: (path: string): Shape => new Shape(k.readStepFile(path)),
    // STEP through XCAF (a newer add-on only): the shape as importSTEP gives it, with the names, structure and colors of the products on `wrapped.xcaf`.
    // Each distinct part is mended once after the read (exchange.cpp); `legacy` mends the parts in the read, as files
    // read before were, for an assembly saved then (model.ts, legacyKey).
    ...(typeof k.readStepXcaf === "function"
      ? {
          importSTEPXcaf: async (blob: Blob): Promise<Shape> => new Shape(k.readStepXcaf(await blob.text(), false, true)),
          importSTEPFileXcaf: (path: string, legacy = false): Shape => new Shape(k.readStepXcaf(path, true, !legacy)),
        }
      : {}),
    // IGES (a newer add-on only).
    ...(typeof k.readIges === "function"
      ? {
          importIGES: async (blob: Blob): Promise<Shape> => new Shape(k.readIges(await blob.text())),
          exportIGES: (items: { shape: Shape }[]): Blob => new Blob([k.writeIges(items.map((i) => i.shape.wrapped))], { type: "application/iges" }),
        }
      : {}),
    readShapeFile: (path: string): Shape => new Shape(k.readShapeFile(path)),
    writeShapeFile: (s: Shape, path: string): void => k.writeShapeFile(s.wrapped, path),
    exportSTEP: (items: { shape: Shape; name?: string; color?: string; faceColors?: { face: number; color: string }[] }[]): Blob => new Blob([k.writeStepNamed(items.map((i) => ({ shape: i.shape.wrapped, name: i.name, color: i.color, faceColors: i.faceColors })))], { type: "application/STEP" }),
    ProjectionCamera,
    drawProjection,
    // An add-on built before the polygonal projection has none: the drawing then uses drawProjection.
    ...(typeof k.projectPoly === "function" ? { drawProjectionPoly } : {}),
    makeVertex: (p: V3): Shape => new Shape(k.vertex(p)),
    getOC: (): never => {
      throw new Error("The native kernel has no WebAssembly bindings: use the kernel operations");
    },
  };
}
