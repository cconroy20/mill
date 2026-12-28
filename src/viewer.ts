// 3D viewport: renders the part, handles the camera, and picks faces, edges and planes.
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { kelvinTint, keyFrom, MAX_K, MIN_K, NEUTRAL_K, RIGS, rigScene, type LightPreset } from "./lighting.ts";
import * as THREE from "three";
import { MeshBVH, acceleratedRaycast } from "three-mesh-bvh";
import { MeshoptSimplifier } from "meshoptimizer";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import type { BuildResult, EdgeMeta, FaceMeta, MeshData } from "./engine.ts";
import type { BasePlane, Frame, Place, V2, V3 } from "./model.ts";
import { baseFrame, dot, placeDir, placePoint, sub } from "./model.ts";
import { PLAIN_LOOK, type Look } from "./looks.ts";

export type Pick =
  | { kind: "face"; id: number; point: V3 }
  | { kind: "edge"; id: number; point: V3 }
  | { kind: "plane"; name: BasePlane }
  | { kind: "datum"; id: string };

export interface Sel {
  kind: "face" | "edge";
  id: number;
}

// Palette chosen to stay distinguishable with red/green color blindness.
/** Where the choice of the View menu for the middle button is kept: "1" when it rolls the view. */
export const MIDDLE_ROLLS_KEY = "mill-middle-rolls";

export const COLORS = {
  part: 0xd3dae2,
  edge: 0x26303a,
  hover: 0x3d8bfd,
  select: 0xf59f00,
  plane: 0x4c6ef5,
  datum: 0xd9480f,
  axisX: 0xe8590c,
  axisY: 0x1c7ed6,
  axisZ: 0x7048e8,
};

const BASE_COLOR = new THREE.Color(COLORS.part);
/** The square of a cut face (Viewer.capMaterial), one unit wide, placed and sized on the plane for each part. */
const CAP_QUAD = new THREE.PlaneGeometry(1, 1);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const WHITE = new THREE.Color(0xffffff);

/** The cut face takes the color of the part: `color`, or the color of the part's material. */
function finishCap(cap: THREE.MeshBasicMaterial, part: THREE.MeshStandardMaterial, color?: THREE.Color): void {
  cap.color.copy(color ?? part.color);
}
const HOVER_COLOR = new THREE.Color(COLORS.hover).lerp(BASE_COLOR, 0.35);
const SELECT_COLOR = new THREE.Color(COLORS.select).lerp(BASE_COLOR, 0.15);
// Print preview: orange for a surface that needs support, blue for a face with a thin wall behind (a pair that
// stays apart with red/green color blindness).
const OVERHANG_COLOR = new THREE.Color(0xe07b00);
const THIN_COLOR = new THREE.Color(0x3f7fd0);
// Working light: the strengths of the two lamps beside the eye, of the sky light and of the studio reflections.
const LAMPS = [1.25, 0.55];
const SKY = 0.7;
const STUDIO = 0.3;
/** The layer of the meshes whose shadow the key light casts: the opaque parts. */
const OPAQUE = 3;
/** How dark the shadow of glass is, as a fraction of the shadow of an opaque part. */
const GLASS_SHADOW = 0.3;
/** The color of the page behind the view, near its middle (body in style.css). */
const PAGE_COLOR = 0xf1f4f9;
// The finish of a part in the working view.
const WORK_FINISH = { metalness: 0.32, roughness: 0.46 };

/** One placed part of an assembly, as the viewer shows it. Items with the same `key` share their geometry. */
export interface PlacedItem {
  id: string;
  key: string;
  mesh: MeshData;
  edges: EdgeMeta[];
  pos: V3;
  quat: [number, number, number, number];
  color: string;
  /** How the part is drawn in the quick render (from its material and finish); absent for a part with neither, which is drawn plain. */
  look?: Look;
  /** The faces of the part, for the tool marks of a machined finish. */
  faces?: FaceMeta[];
  /** A surface body (faces that enclose no volume): cut by a section, but left out of the count that fills the cut. */
  surface?: boolean;
  /** Drawn as a faint ghost, and passed over by a click in the view. */
  faint?: boolean;
}

interface PlacedObject {
  group: THREE.Group;
  mesh: THREE.Mesh;
  lines: LineSegments2 | null;
  color: THREE.Color;
  batch?: undefined;
  /** In a large assembly: the bounding box drawn in place of the part while the part is small on screen. */
  box?: THREE.Mesh;
  /** In a large assembly: the part with its simplified mesh, at a middle size on screen (made when first needed). */
  mid?: THREE.Mesh;
  /** The stencil passes of the section view. */
  stencils?: THREE.Mesh[];
  /** The cut face of the part in the section view, drawn after the stencil passes of the part. */
  cap?: THREE.Mesh;
}

/**
 * The copies of one part in a large assembly, drawn together as one instanced mesh: half a million separate
 * objects would neither fit in memory nor draw at a usable speed. The copies have no edge lines.
 */
interface Batch {
  mesh: THREE.InstancedMesh;
  /**
   * The stencil passes of the section view, on instance matrices of their own: those of the copies that cross the
   * plane of the section (Viewer.cutCopies).
   */
  stencils: THREE.InstancedMesh[];
  /** The cut faces of the copies that cross the plane, one square for each, in the color of each copy. */
  cap?: THREE.InstancedMesh;
  /** The plane and the versions of the placements and the colors for which the copies that cross the plane were last found, then their number. */
  cutAt?: number[];
  /** The placed part of each instance. */
  ids: string[];
  /** The copies drawn as their bounding boxes, while each copy covers only a few pixels on screen. */
  box: THREE.InstancedMesh;
  /** The radius of the bounding sphere of the part, and the center of the sphere of each copy (x, y, z per copy). */
  radius: number;
  centers: Float32Array;
  /**
   * For a part of many triangles in all its copies: the copies drawn in full in groups by place, so that groups out
   * of view are left out of the frame. `mesh` then holds every copy for picking but is not drawn in full detail.
   * `where` gives, for each copy, its group and its place in the group.
   */
  groups: { mesh: THREE.InstancedMesh; stale: boolean; edges: THREE.LineSegments | null; mid?: THREE.InstancedMesh }[];
  /** The copies drawn with the simplified mesh of the part, at a middle size on screen (made when first needed). */
  mid?: THREE.InstancedMesh;
  /** The edge lines of the copies, thin, on the same instance matrices as `mesh` (null for a part with no edges, or in groups). */
  edges: THREE.LineSegments | null;
  /** The edge lines as segment ends, for the groups. */
  thin: Float32Array | null;
  where: Int32Array;
  /** How the batch is drawn now (applyDetail). */
  tier: Tier;
}

/** A batch with more triangles than this in all its copies is drawn in full in groups by place (tests set fewer)... */
const groupTriangles = (): number => Number(globalThis.localStorage?.getItem("mill-group-triangles")) || 300000;
/** ...of at most this many groups. */
const MOST_GROUPS = 16;

/** A picture is drawn in tiles of this many pixels, at most this long on a side, and at most this many pixels in all. */
const PICTURE_TILE = 2048;
const PICTURE_SIDE = 16384;
const PICTURE_AREA = 2.6e8;

/**
 * The number of directions of the outline of a model framed for a movie (Viewer.framing). Between two neighboring
 * directions the outline falls short of a rounded model by under 1% of the size of the model, well inside the margin
 * of a frame (8%).
 */
const OUTLINE_DIRS = 256;

/** The frames of a movie (Viewer.beginMovie). */
export interface MovieFrames {
  /** The frame, drawn by `draw`. */
  canvas: HTMLCanvasElement;
  /** The middle of the model, as framed (Viewer.framingBox). */
  center: V3;
  /** The extent of the model along an axis, as framed. */
  range(axis: "x" | "y" | "z"): [number, number];
  draw(): void;
  /** Put the camera at `target`, looking along -`dir`, at `zoom`. */
  aim(dir: V3, target: V3, zoom: number): void;
  /** The zoom at which the model, seen from `dir` with `about` (default `center`) in the middle, fills the frame. */
  zoomToFit(dir: V3, about?: V3): number;
  end(): void;
}

/** How a part of a large assembly is drawn: in full, with its simplified mesh, as its box, or not at all. */
type Tier = "full" | "mid" | "box" | "none";
/** A part in a large assembly is drawn in full from this size on screen (the diameter of its bounding sphere, in pixels)... */
const FULL_DETAIL_PX = 96;
/** ...with its simplified mesh from this size... */
const MID_DETAIL_PX = 16;

/** The tier of a part of a given size on screen; `coarse`: the part has a simplified mesh (else full detail stands in). */
function tierOf(px: number, coarse: boolean): Tier {
  if (px >= FULL_DETAIL_PX) return "full";
  if (px >= MID_DETAIL_PX) return coarse ? "mid" : "full";
  return px >= SEEN_PX ? "box" : "none";
}
/** ...as its bounding box below that size, and not at all below this one. */
const SEEN_PX = 0.75;
/** While the view moves, a batch with more triangles than this in all its copies is drawn as boxes. */
const MOVING_BATCH_TRIANGLES = 300000;
/** In a large assembly, a part placed once has edge lines from this size on screen (smaller, the lines are noise and costly). */
const LINES_PX = 48;

/**
 * The depth bias of a placed part, one of eight small steps chosen from the part: where two parts touch face to face,
 * the shared face is drawn by one of the two the same way in every frame, not in stripes of both (seen in a cut).
 * The steps are far smaller than any gap between parts that do not touch. Copies of one part share their step.
 */
function depthBias(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return 1.5 + 2 * ((h >>> 0) % 8);
}

/** The bounding box of a part as a mesh: 12 triangles. */
function boxOf(geom: THREE.BufferGeometry): THREE.BoxGeometry {
  const bb = geom.boundingBox!;
  const size = bb.getSize(new THREE.Vector3());
  const box = new THREE.BoxGeometry(Math.max(size.x, 1e-3), Math.max(size.y, 1e-3), Math.max(size.z, 1e-3));
  const mid = bb.getCenter(new THREE.Vector3());
  box.translate(mid.x, mid.y, mid.z);
  return box;
}

type TreeGeometry = THREE.BufferGeometry & { boundsTree?: MeshBVH; coarse?: THREE.BufferGeometry | null };

/**
 * A simplified mesh of a part (meshoptimizer), for a middle size on screen: about an eighth of the triangles, no
 * further from the part than 2% of its size. The positions and normals are shared with the full mesh; only the
 * triangles differ. Null for a mesh that does not simplify well, or that is small already.
 */
function coarsen(g: TreeGeometry): void {
  if (g.coarse !== undefined || !g.index) return;
  const index = g.index.array as Uint32Array;
  g.coarse = null;
  if (index.length < 3 * 1500 || !MeshoptSimplifier.supported) return;
  const positions = (g.getAttribute("position") as THREE.BufferAttribute).array as Float32Array;
  const [fewer] = MeshoptSimplifier.simplify(index, positions, 3, Math.max(3 * 200, Math.floor(index.length / 8 / 3) * 3), 0.02);
  if (fewer.length > index.length * 0.6) return;
  const c = new THREE.BufferGeometry();
  c.setAttribute("position", g.getAttribute("position"));
  c.setAttribute("normal", g.getAttribute("normal"));
  c.setIndex(new THREE.BufferAttribute(fewer, 1));
  c.boundingBox = g.boundingBox;
  c.boundingSphere = g.boundingSphere;
  g.coarse = c;
}

/** An instanced mesh on the instances of another (the same matrices and colors), with another geometry. */
function sameCopies(on: THREE.InstancedMesh, geom: THREE.BufferGeometry): THREE.InstancedMesh {
  const m = new THREE.InstancedMesh(geom, on.material, on.count);
  m.instanceMatrix = on.instanceMatrix;
  m.instanceColor = on.instanceColor;
  m.boundingSphere = on.boundingSphere;
  m.castShadow = on.castShadow;
  m.receiveShadow = on.receiveShadow;
  m.raycast = () => {}; // picking goes to the batch itself
  return m;
}

/** A search tree over the triangles of a mesh (three-mesh-bvh). "indirect" keeps the order of the triangles, which the face ranges of the part refer to. */
function growTree(g: TreeGeometry): void {
  if (!g.boundsTree && g.index) g.boundsTree = new MeshBVH(g, { indirect: true });
}

/**
 * Picking through the search tree of the mesh: a part of a million triangles is searched in well under a
 * millisecond. A mesh whose tree is not made yet is searched triangle by triangle; the trees are made between
 * frames (Viewer.growTrees), so that the cursor never waits for one. A small mesh gets its tree at once.
 */
function treeRaycast(this: THREE.Mesh, raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
  const g = this.geometry as TreeGeometry;
  if (!g.boundsTree && (g.index?.count ?? 0) <= 30000) growTree(g);
  if (g.boundsTree) acceleratedRaycast.call(this, raycaster, hits);
  else THREE.Mesh.prototype.raycast.call(this, raycaster, hits);
}

/**
 * Rays that start at the near plane of the view. For an orthographic camera, three.js starts a ray in the plane of the
 * camera, but the view draws parts in front of that plane too, up to the near plane, 5 m nearer. A part drawn there
 * could not be picked: the ray passed through the part and found the part behind. The camera stands 1 m in front of
 * the point the view turns about, so this was seen only in assemblies a few meters across.
 */
function raysFromNearPlane(rc: THREE.Raycaster): THREE.Raycaster {
  const set = rc.setFromCamera.bind(rc);
  rc.setFromCamera = (coords: THREE.Vector2, camera: THREE.Camera): void => {
    set(coords, camera);
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) rc.ray.origin.set(coords.x, coords.y, -1).unproject(camera);
  };
  return rc;
}

/** A placed part drawn as one instance of a batch. */
interface BatchedObject {
  batch: Batch;
  index: number;
  color: THREE.Color;
  pos: V3;
  quat: [number, number, number, number];
}

type ShownObject = PlacedObject | BatchedObject;

/** From this many placed parts on, the copies of a part placed more than once are drawn as batches (tests set fewer). */
function batchFrom(): number {
  const n = Number(globalThis.localStorage?.getItem("mill-batch-from"));
  return Number.isFinite(n) && n > 0 ? n : 10000;
}

const matrixOf = (pos: V3, quat: [number, number, number, number]): THREE.Matrix4 =>
  new THREE.Matrix4().compose(new THREE.Vector3(pos[0], pos[1], pos[2]), new THREE.Quaternion(quat[0], quat[1], quat[2], quat[3]), new THREE.Vector3(1, 1, 1));

/** A display-only cut through the part: the plane is normal to an axis at the given offset. */
export interface Section {
  axis: "x" | "y" | "z";
  offset: number;
  flip: boolean;
}

/**
 * Tool marks of a machined part, as two values for each vertex. `tangent` is the direction in the surface across
 * the marks, along which a highlight stretches; `markOn` is 0 for a face with no marks, 1 for straight lines and
 * 2 for a brushed flat. The cutter is taken to stand along Z, as on a mill.
 *   A flat face square to Z (a top or a bottom) is brushed: fine straight streaks along the direction in the face
 *   nearest to X.
 *   Any other flat face (a wall, a chamfer) is cut by the side of the cutter: straight lines that run level, along
 *   the face.
 *   A round face with its center line along Z (a hole, a boss, the corner of a pocket) has rings, level like the
 *   lines of a wall; so does a round face that goes at least halfway round its center line (a turned diameter).
 *   Any other face (the round of an edge, a cone, a torus) is smooth.
 * The marks follow these rules of the shop, not the real path of a cutter.
 */
function markAttributes(md: MeshData, faces: FaceMeta[]): { tangent: Float32Array; on: Float32Array } {
  const count = md.positions.length / 3;
  const tangent = new Float32Array(count * 4);
  const on = new Float32Array(count);
  const byId = new Map(faces.map((f) => [f.id, f]));
  const nrm = md.normals;
  const pos = md.positions;
  // Every vertex starts with some direction square to its normal (a zero direction would break the shading).
  for (let v = 0; v < count; v++) {
    const nx = nrm[3 * v], ny = nrm[3 * v + 1], nz = nrm[3 * v + 2];
    // n x Z, or n x X where the normal runs along Z.
    let tx = ny, ty = -nx, tz = 0;
    if (tx * tx + ty * ty < 1e-6) { tx = 0; ty = nz; tz = -ny; }
    const l = Math.hypot(tx, ty, tz) || 1;
    tangent.set([tx / l, ty / l, tz / l, 1], 4 * v);
  }
  const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  /** How far round its center line a round face goes, in radians, from the corners of its triangles. */
  const span = (g: { start: number; count: number }, axis: { p: V3; d: V3 }): number => {
    const d = axis.d;
    const e1 = cross(d, Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
    const l1 = Math.hypot(...e1) || 1;
    const u: V3 = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
    const w = cross(d, u);
    const angles: number[] = [];
    for (let i = g.start; i < g.start + g.count; i++) {
      const v = md.indices[i];
      const r: V3 = [pos[3 * v] - axis.p[0], pos[3 * v + 1] - axis.p[1], pos[3 * v + 2] - axis.p[2]];
      angles.push(Math.atan2(r[0] * w[0] + r[1] * w[1] + r[2] * w[2], r[0] * u[0] + r[1] * u[1] + r[2] * u[2]));
    }
    if (angles.length < 2) return 0;
    angles.sort((a, b) => a - b);
    let gap = 2 * Math.PI - (angles[angles.length - 1] - angles[0]);
    for (let k = 1; k < angles.length; k++) gap = Math.max(gap, angles[k] - angles[k - 1]);
    return 2 * Math.PI - gap;
  };
  for (const g of md.faceGroups) {
    const f = byId.get(g.faceId);
    if (!f) continue;
    let t: V3 | null = null;
    let kind = 1;
    if (f.planar) {
      const n = f.n;
      if (Math.abs(n[2]) > 0.999) {
        // Brushed: streaks along the direction in the face nearest to X; the tangent runs across them.
        const base: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        const d = base[0] * n[0] + base[1] * n[1] + base[2] * n[2];
        const pass: V3 = [base[0] - d * n[0], base[1] - d * n[1], base[2] - d * n[2]];
        t = cross(n, pass);
        kind = 2;
      } else {
        // Cut by the side of the cutter: level lines along the face; across them is the steepest direction in the face.
        t = cross(n, cross([0, 0, 1], n));
      }
    } else if (f.axis && (Math.abs(f.axis.d[2]) > 0.999 || span(g, f.axis) >= Math.PI - 1e-3)) t = f.axis.d; // rings: a highlight runs along the line
    if (!t) continue;
    const l = Math.hypot(t[0], t[1], t[2]);
    if (l < 1e-9) continue;
    for (let i = g.start; i < g.start + g.count; i++) {
      const v = md.indices[i];
      tangent.set([t[0] / l, t[1] / l, t[2] / l, 1], 4 * v);
      on[v] = kind;
    }
  }
  return { tangent, on };
}

/** Put the tool-mark values on a geometry (once). */
function addMarks(geom: THREE.BufferGeometry, md: MeshData, faces: FaceMeta[]): void {
  if (geom.getAttribute("markOn")) return;
  const m = markAttributes(md, faces);
  geom.setAttribute("tangent", new THREE.BufferAttribute(m.tangent, 4));
  geom.setAttribute("markOn", new THREE.BufferAttribute(m.on, 1));
}

/**
 * The material of a machined metal: the physically based material of three.js with stretched highlights, and a
 * few lines of shader that draw the marks of the cutter.
 *   On a wall the feed lines (0.2 mm apart, a ridge for each pass) run level; on a round face they are rings.
 *   A flat top or bottom is brushed: fine streaks along one direction at spacings of 0.05, 0.15 and 0.45 mm, each
 *   of its own depth and coming and going along its length, and the highlight stretches across the brush.
 *   The depth of the lines changes a little from patch to patch, as on a real part.
 * Each spacing fades out before its lines get as small as a pixel, so that no moire shows.
 */
function machinedMaterial(params: THREE.MeshStandardMaterialParameters): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({ ...params, anisotropy: 0.45 });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float markOn;\nvarying float vMarkS;\nvarying float vMarkU;\nvarying float vMarkOn;\nvarying vec3 vMarkP;")
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\n#ifdef USE_TANGENT\n\tvMarkS = dot( position, tangent.xyz );\n\tvMarkU = dot( position, cross( normal, tangent.xyz ) );\n#else\n\tvMarkS = 0.0;\n\tvMarkU = 0.0;\n#endif\n\tvMarkOn = markOn;\n\tvMarkP = position;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying float vMarkS;
varying float vMarkU;
varying float vMarkOn;
varying vec3 vMarkP;
float markHash( float x ) { return fract( sin( x * 127.1 ) * 43758.5453 ); }
float markNoise( float x ) { float i = floor( x ); float f = fract( x ); return mix( markHash( i ), markHash( i + 1.0 ), f * f * ( 3.0 - 2.0 * f ) ) - 0.5; }
float markHash3( vec3 p ) { return fract( sin( dot( p, vec3( 127.1, 311.7, 74.7 ) ) ) * 43758.5453 ); }
float markNoise3( vec3 p ) {
	vec3 i = floor( p ); vec3 f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( mix( markHash3( i ), markHash3( i + vec3( 1, 0, 0 ) ), f.x ), mix( markHash3( i + vec3( 0, 1, 0 ) ), markHash3( i + vec3( 1, 1, 0 ) ), f.x ), f.y ),
		mix( mix( markHash3( i + vec3( 0, 0, 1 ) ), markHash3( i + vec3( 1, 0, 1 ) ), f.x ), mix( markHash3( i + vec3( 0, 1, 1 ) ), markHash3( i + vec3( 1, 1, 1 ) ), f.x ), f.y ), f.z );
}
// The lines of one spacing: a ridge for each pass, of its own depth, a slow drift, and a rare deeper scratch.
float markLines( float q, float pitch, float width ) {
	float x = q / pitch;
	float pass = floor( x );
	float ridge = abs( fract( x ) - 0.5 ) - 0.25;
	return ( ridge * ( 0.85 + 0.3 * markHash( pass ) ) + 0.1 * markNoise( x * 0.37 ) ) * clamp( 1.0 - 4.0 * width / pitch, 0.0, 1.0 );
}`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
	// Across the marks, in the directions of the tangent and the bitangent: there the highlight stretches.
	vec2 markDir = vec2( 1.0, 0.0 );
	float markQ = vMarkS + 0.04 * ( markNoise3( vMarkP * 0.11 ) - 0.5 );
	float markWidth = fwidth( markQ );
	float markDepth = 0.8 + 0.4 * markNoise3( vMarkP * 0.06 + 11.0 );
	float marks = 0.0;
	if ( vMarkOn > 1.5 ) {
		// A brushed flat: fine streaks along the brush at three spacings, each streak of its own depth, and each
		// coming and going along its length.
		for ( int k = 0; k < 3; k++ ) {
			float pitch = 0.05 * pow( 3.0, float( k ) );
			float x = markQ / pitch;
			float i = floor( x );
			float streak = ( markHash( i * 1.37 + float( k ) * 17.0 ) - 0.5 ) * ( 0.5 + markNoise( vMarkU / ( 40.0 * pitch ) + i * 7.31 ) );
			marks += ( 0.5 - 0.15 * float( k ) ) * streak * clamp( 1.0 - 2.0 * markWidth / pitch, 0.0, 1.0 );
		}
		marks *= 5.0 * markDepth;
	} else marks = min( vMarkOn, 1.0 ) * markDepth * markLines( markQ, 0.2, markWidth );
	roughnessFactor = clamp( roughnessFactor * ( 1.0 + 0.3 * marks ), 0.04, 1.0 );
	diffuseColor.rgb *= 1.0 + 0.04 * marks;`,
      )
      .replace(
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>
#ifdef USE_ANISOTROPY
	// Faces with no tool marks (fillets, cones) shade evenly. On a brushed flat the highlight stretches across the
	// brush half as much as on a wall: a full stretch on a flat seen at an angle broke into speckles.
	material.anisotropy *= vMarkOn > 1.5 ? 0.5 : min( vMarkOn, 1.0 );
	material.alphaT = mix( pow2( material.roughness ), 1.0, pow2( material.anisotropy ) );
	material.anisotropyT = tbn[ 0 ] * markDir.x + tbn[ 1 ] * markDir.y;
	material.anisotropyB = tbn[ 1 ] * markDir.x - tbn[ 0 ] * markDir.y;
#endif`,
      );
  };
  mat.customProgramCacheKey = () => "mill-machined-10";
  return mat;
}

/**
 * The material of a clear part in the Render view: glass or a clear plastic that lets light through and bends it,
 * reflects the studio at its faces (strongly at a grazing angle), and takes on the tint of the material with depth
 * (amber Zerodur, yellow zinc selenide; a faint tint for optical glass). The thickness that bends the view behind is
 * taken from the size of the part.
 */
function glassMaterial(look: Look, geom: THREE.BufferGeometry): (params: THREE.MeshStandardMaterialParameters) => THREE.MeshPhysicalMaterial {
  geom.computeBoundingBox();
  const size = geom.boundingBox ? geom.boundingBox.getSize(new THREE.Vector3()) : new THREE.Vector3(10, 10, 10);
  const small = Math.max(1e-3, Math.min(size.x, size.y, size.z));
  // A strong color (Kapton, Zerodur) shows within the part; a pale one (glass, acrylic) shows only through its length.
  const tint = new THREE.Color(look.color);
  const hsl = tint.getHSL({ h: 0, s: 0, l: 0 });
  const far = hsl.s > 0.3 ? 1.5 * small : 8 * small;
  return (params) =>
    new THREE.MeshPhysicalMaterial({
      ...params,
      vertexColors: false,
      color: 0xffffff,
      metalness: 0,
      roughness: Math.min(look.roughness, 0.02),
      transmission: 1,
      ior: 1.5,
      thickness: 0.5 * small,
      attenuationColor: tint,
      attenuationDistance: far,
      specularIntensity: 1,
      transparent: false,
      opacity: 1,
      depthWrite: true,
    });
}

/** A stand-in for the renderer on a computer with no 3D graphics: the same calls, and nothing drawn. */
function blindRenderer(): THREE.WebGLRenderer {
  const canvas = document.createElement("canvas");
  const none = () => {};
  return {
    domElement: canvas,
    localClippingEnabled: true,
    toneMapping: THREE.NoToneMapping,
    shadowMap: { enabled: false, type: THREE.PCFShadowMap, autoUpdate: false, needsUpdate: false },
    setPixelRatio: none,
    setClearColor: none,
    setSize: (w: number, h: number) => {
      canvas.width = Math.max(1, w);
      canvas.height = Math.max(1, h);
    },
    render: none,
    clearStencil: none,
    dispose: none,
  } as unknown as THREE.WebGLRenderer;
}

export class Viewer {
  readonly dom: HTMLElement;
  readonly renderer: THREE.WebGLRenderer;
  /** True if 3D graphics could not be started: nothing is drawn, and everything else works. */
  blind = false;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.OrthographicCamera;
  readonly controls: OrbitControls;
  onCameraChange: (() => void) | null = null;
  /** True while a picture or a movie is drawn: the pointer must not change the highlights then. */
  capturing = false;

  private partGroup = new THREE.Group();
  private planeGroup = new THREE.Group();
  private gridGroup = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private meshData: MeshData | null = null;
  private edgeLines: LineSegments2 | null = null;
  private hoverLines: LineSegments2 | null = null;
  private selectLines: LineSegments2 | null = null;
  private lineMaterials: LineMaterial[] = [];
  private faces = new Map<number, FaceMeta>();
  private edges = new Map<number, EdgeMeta>();
  private faceVertexRange = new Map<number, [number, number]>();
  private hover: Sel | null = null;
  private selection: Sel[] = [];
  /** Faces painted in colors of their own, e.g. the held, loaded and probed faces of an analysis. */
  private faceTints: { id: number; color: THREE.Color }[] = [];
  /** The results of an analysis drawn in place of the part: the boundary of the mesh, colored and perhaps deformed. */
  private studyMesh: THREE.Mesh | null = null;
  private studyData: { positions: Float32Array; indices: Uint32Array; colors: Float32Array } | null = null;
  /** The faces of a body picked out from the list of bodies. */
  private bodyFaces: number[] = [];
  /** The faces of that body drawn again a little nearer the camera, so they win over the faces of a body that overlaps. */
  private bodyMesh: THREE.Mesh | null = null;
  private planeMeshes: THREE.Mesh[] = [];
  /** The reference planes and axes of the part (setDatums). Drawn with the grid, so a picture leaves them out. */
  private datumGroup = new THREE.Group();
  private datumMeshes: THREE.Mesh[] = [];
  private datumHover: string | null = null;
  private datumLit: string | null = null;
  private hoverPlane: BasePlane | null = null;
  private raycaster = raysFromNearPlane(new THREE.Raycaster());
  // A render is due (dirty); the shadow of the quick render is drawn again only when the scene changed, not when the eye moved.
  private dirty = true;
  private shadowStale = true;
  /** The bounds of the model, kept while a movie is made: the model does not change, and in a large assembly each count of the bounds takes a pass over every part. */
  private movieBounds: { center: THREE.Vector3; points: THREE.Vector3[] } | null = null;
  private get needsRender(): boolean {
    return this.dirty;
  }
  private set needsRender(v: boolean) {
    this.dirty = v;
    if (v) this.shadowStale = true;
  }
  // Quick render: the finished part with no edge lines, in the look of its material, over a soft shadow.
  private quick = false;
  private partLook: Look | null = null;
  private baseColor = BASE_COLOR.clone();
  private furniture = new THREE.Group();
  private hemi!: THREE.HemisphereLight;
  /** The surroundings that faces reflect: a light room for working, and the room of each lighting of the Render view. */
  private roomEnv: THREE.Texture | null = null;
  private rigEnvs = new Map<string, THREE.Texture>();
  /** The lighting of the Render view, and its turn about the vertical in degrees. */
  private lightPreset: LightPreset = "studio";
  private lightTurn = 0;
  private lightK = NEUTRAL_K;
  private lightEV = 0;
  private lamps: THREE.DirectionalLight[] = [];
  private keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
  /**
   * A second lamp in the place of the key light that gives no light: its shadow map holds the glass as well as the
   * opaque parts, at a fraction of full strength. The key light casts the shadow of the opaque parts alone (the
   * layer OPAQUE). On the floor the two masks multiply, so glass by itself leaves a pale shadow.
   */
  private glassLight = new THREE.DirectionalLight(0xffffff, 0);
  private ground: THREE.Mesh;
  /** The Render view draws the shadow on the ground unless switched off (the shadow box of the Render panel). */
  private groundShadow = true;
  // Print preview: surfaces that need support and faces with thin walls are tinted, and the print bed is drawn under the part.
  private printView: { down: THREE.Vector3; limit: number; thin: Set<number> } | null = null;
  private printGroup = new THREE.Group();
  private tween: { t0: number; dur: number; from: THREE.Vector3; to: THREE.Vector3; zoom0: number; zoom1: number; target0: THREE.Vector3; target1: THREE.Vector3 } | null = null;
  private ghost = false;
  private sketchGrid: THREE.Object3D | null = null;
  private bboxDiag = 100;
  /** A sphere around the model and the floor grid: the depth range of the view reaches past the sphere (fitDepth). */
  private depthSphere = new THREE.Sphere(new THREE.Vector3(), 0);
  private gridExtent = 0;
  private section: Section | null = null;
  private clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
  private capMesh: THREE.Mesh | null = null;
  private lastResult: BuildResult | null = null;
  // Assembly display: placed parts (asmGroup), or faint parts around a part that is being edited (contextGroup).
  private asmGroup = new THREE.Group();
  private contextGroup = new THREE.Group();
  private placed = new Map<string, ShownObject>();
  /** Placed parts in batches that are drawn tinted now (selected or under the cursor), to undo the tint. */
  private tinted = new Set<string>();
  /** The stand-in that the move handle holds when the handle is on a part drawn in a batch. */
  private proxy: THREE.Group | null = null;
  private placedGeoms = new Map<string, { geom: THREE.BufferGeometry; lines: LineSegmentsGeometry | null; thin: Float32Array | null }>();
  private asmHover: string | null = null;
  private asmSelected = new Set<string>();
  private gizmo: TransformControls | null = null;
  private gizmoTarget: string | null = null;
  private gizmoHelper: THREE.Object3D | null = null;
  private faceMarks: THREE.Mesh[] = [];
  private lastPlaced: PlacedItem[] | null = null;
  /** The placed parts of the last fill by id, and by part: where each stands in `lastPlaced` (Viewer.setPlacedFaint). */
  private placedIndex: { items: PlacedItem[]; at: Map<string, number>; byKey: Map<string, number[]> } | null = null;
  private faceMarkKey = "[]";
  /** Called while a placed part is dragged with the move or turn handle, and once more (done) when released. */
  onPlacedChange: ((id: string, pos: V3, quat: [number, number, number, number], done: boolean) => void) | null = null;

  constructor(dom: HTMLElement) {
    this.dom = dom;
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true, stencil: true });
    } catch {
      // A computer that cannot start 3D graphics (WebGL): the program still runs, with an empty view and a note.
      // Parts are built, measured, saved and exported as usual.
      this.renderer = blindRenderer();
      this.blind = true;
      dom.appendChild(Object.assign(document.createElement("div"), { id: "noglnote", textContent: "This computer could not start 3D graphics (WebGL), so the view stays empty. Parts are built, saved and exported as usual." }));
    }
    this.renderer.localClippingEnabled = true;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x000000, 0);
    // Glass sees the opaque scene through a picture drawn first. On a see-through canvas three.js fills that picture
    // with half-clear white, and glass came out as a white blob; the picture takes the color behind the canvas instead.
    {
      const r = this.renderer;
      const set = r.setClearColor.bind(r);
      const white = new THREE.Color(0xffffff);
      r.setClearColor = (color: THREE.ColorRepresentation, alpha?: number) => (alpha === 0.5 && new THREE.Color(color).equals(white) ? set(PAGE_COLOR, 1) : set(color, alpha));
    }
    dom.appendChild(this.renderer.domElement);

    this.camera = new THREE.OrthographicCamera(-100, 100, 100, -100, -5000, 5000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(180, -220, 160);
    this.camera.zoom = 1;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = false;
    this.controls.zoomToCursor = true;
    this.controls.rotateSpeed = 0.9;
    this.controls.zoomSpeed = 1.4;
    this.controls.minZoom = 0.01;
    this.controls.maxZoom = 2000;
    // A drag that starts on the part turns the view about the point under the pointer, which stays put on the screen.
    // A drag that starts off the part turns the view about the middle of the view.
    dom.addEventListener("pointerdown", (ev) => (this.downAt = [ev.clientX, ev.clientY]), { capture: true });
    this.listenForRoll(dom);
    this.controls.addEventListener("start", () => this.startPivot());
    this.controls.addEventListener("end", () => (this.pivot = null));
    this.controls.addEventListener("change", () => {
      this.dirty = true;
      if (this.pivot) this.holdPivot();
      this.onCameraChange?.();
      // While the view moves, a large assembly is drawn with less detail; full detail comes back once the view rests.
      this.movingUntil = performance.now() + 250;
      clearTimeout(this.restTimer);
      this.restTimer = window.setTimeout(() => (this.dirty = true), 270);
    });

    // Lighting: soft sky light plus two lamps that travel with the camera,
    // so that faces at different angles always read as different shades.
    // A soft studio environment gives the part faint reflections, so curved faces read as machined metal.
    if (!this.blind) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.roomEnv = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      this.scene.environment = this.roomEnv;
      this.scene.environmentIntensity = 0.3;
      pmrem.dispose();
    }
    this.hemi = new THREE.HemisphereLight(0xffffff, 0xb4bcc7, 0.7);
    this.hemi.position.set(0, 0, 1); // z is up
    this.scene.add(this.hemi);
    const lamp = (intensity: number, x: number, y: number) => {
      const l = new THREE.DirectionalLight(0xffffff, intensity);
      // Positions are in camera space: the lamp shines into the scene from beside the viewer.
      l.position.set(x, y, 0);
      l.target.position.set(0, 0, -10);
      this.camera.add(l, l.target);
      this.lamps.push(l);
    };
    lamp(LAMPS[0], -6, 9);
    lamp(LAMPS[1], 8, -3);
    this.scene.add(this.camera);

    // The quick render adds one lamp fixed in the scene, which casts the shadow, and a floor that shows only the shadow.
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(2048, 2048);
    this.keyLight.shadow.radius = 5;
    this.keyLight.visible = false;
    this.keyLight.shadow.camera.layers.set(OPAQUE);
    this.glassLight.castShadow = true;
    this.glassLight.shadow.mapSize.set(2048, 2048);
    this.glassLight.shadow.radius = 5;
    this.glassLight.shadow.intensity = GLASS_SHADOW;
    this.glassLight.visible = false;
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.26, depthWrite: false }));
    this.ground.receiveShadow = true;
    this.ground.renderOrder = -1;
    this.ground.visible = false;
    this.scene.add(this.keyLight, this.keyLight.target, this.glassLight, this.glassLight.target, this.ground);

    this.furniture.add(this.gridGroup, this.datumGroup);
    this.scene.add(this.furniture, this.planeGroup, this.partGroup, this.asmGroup, this.contextGroup, this.printGroup);
    this.asmGroup.visible = false;
    this.buildGrid(100);
    this.buildAxes();
    this.buildBasePlanes(40);
    this.planeGroup.visible = false;

    const ro = new ResizeObserver(() => this.resize());
    ro.observe(dom);
    this.resize();
    const loop = () => {
      requestAnimationFrame(loop);
      this.frame();
    };
    loop();
  }

  // ---------- scene furniture ----------

  private buildGrid(extent: number): void {
    this.gridGroup.clear();
    this.gridExtent = extent;
    const step = niceStep(extent / 10);
    const half = Math.ceil(extent / step) * step;
    const minor: number[] = [];
    const major: number[] = [];
    for (let v = -half; v <= half + 1e-9; v += step) {
      const k = Math.round(v / step);
      const target = k % 5 === 0 ? major : minor;
      target.push(v, -half, 0, v, half, 0, -half, v, 0, half, v, 0);
    }
    const mk = (pts: number[], color: number, opacity: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
      const m = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
      const l = new THREE.LineSegments(g, m);
      l.renderOrder = -2;
      return l;
    };
    this.gridGroup.add(mk(minor, 0x7b8794, 0.13), mk(major, 0x7b8794, 0.28));
  }

  private buildAxes(): void {
    const len = 12;
    const mk = (dir: V3, color: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, dir[0] * len, dir[1] * len, dir[2] * len], 3));
      const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 }));
      l.renderOrder = 5;
      return l;
    };
    const axes = new THREE.Group();
    axes.add(mk([1, 0, 0], COLORS.axisX), mk([0, 1, 0], COLORS.axisY), mk([0, 0, 1], COLORS.axisZ));
    axes.name = "axes";
    this.furniture.add(axes);
  }

  private buildBasePlanes(size: number): void {
    this.planeGroup.clear();
    this.planeMeshes = [];
    for (const name of ["XY", "XZ", "YZ"] as BasePlane[]) {
      const f = baseFrame(name);
      const g = new THREE.BufferGeometry();
      const c = (u: number, v: number) => [f.x[0] * u + f.y[0] * v, f.x[1] * u + f.y[1] * v, f.x[2] * u + f.y[2] * v];
      const pts = [c(-size, -size), c(size, -size), c(size, size), c(-size, size)].flat();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      const m = new THREE.MeshBasicMaterial({
        color: COLORS.plane,
        transparent: true,
        opacity: 0.1,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(g, m);
      mesh.userData.plane = name;
      mesh.renderOrder = 2;
      const outline = new THREE.LineLoop(
        new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(pts, 3)),
        new THREE.LineBasicMaterial({ color: COLORS.plane, transparent: true, opacity: 0.55 }),
      );
      mesh.add(outline);
      this.planeGroup.add(mesh);
      this.planeMeshes.push(mesh);
    }
  }

  /**
   * Draw the reference planes and axes of the part: each plane as a rectangle over the shadow of the part on the
   * plane, and each axis as a line across the part, both a little larger than the part. `box` is the box of the
   * part (null for none).
   */
  setDatums(list: { id: string; frame?: Frame; line?: { p: V3; d: V3 } }[], box: { min: V3; max: V3 } | null): void {
    for (const o of this.datumGroup.children) {
      o.traverse((q: any) => {
        q.geometry?.dispose();
        q.material?.dispose();
      });
    }
    this.datumGroup.clear();
    this.datumMeshes = [];
    const lo = box?.min ?? [-10, -10, -10];
    const hi = box?.max ?? [10, 10, 10];
    const corners: V3[] = [];
    for (const a of [lo[0], hi[0]]) for (const b of [lo[1], hi[1]]) for (const c of [lo[2], hi[2]]) corners.push([a, b, c]);
    const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const margin = Math.max(0.08 * diag, 2);
    const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    // The span of the corners of the box along a direction, measured from a point.
    const span = (from: V3, dir: V3): [number, number] => {
      const t = corners.map((q) => dot3([q[0] - from[0], q[1] - from[1], q[2] - from[2]], dir));
      return [Math.min(...t) - margin, Math.max(...t) + margin];
    };
    for (const d of list) {
      if (d.frame) {
        const { o, x, y } = d.frame;
        const [u0, u1] = span(o, x);
        const [v0, v1] = span(o, y);
        const at = (u: number, v: number) => [o[0] + x[0] * u + y[0] * v, o[1] + x[1] * u + y[1] * v, o[2] + x[2] * u + y[2] * v];
        const pts = [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)].flat();
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
        g.setIndex([0, 1, 2, 0, 2, 3]);
        const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: COLORS.datum, transparent: true, opacity: 0.04, side: THREE.DoubleSide, depthWrite: false }));
        mesh.userData.datum = d.id;
        mesh.renderOrder = 2;
        mesh.add(new THREE.LineLoop(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial({ color: COLORS.datum, transparent: true, opacity: 0.5 })));
        this.datumGroup.add(mesh);
        this.datumMeshes.push(mesh);
      } else if (d.line) {
        const { p, d: dir } = d.line;
        const [t0, t1] = span(p, dir);
        const pts = [p[0] + dir[0] * t0, p[1] + dir[1] * t0, p[2] + dir[2] * t0, p[0] + dir[0] * t1, p[1] + dir[1] * t1, p[2] + dir[2] * t1];
        const line = new THREE.Line(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial({ color: COLORS.datum, transparent: true, opacity: 0.6 }));
        line.userData.datum = d.id;
        line.renderOrder = 5;
        this.datumGroup.add(line);
      }
    }
    this.paintDatums();
  }

  /** Show or hide the reference planes and axes (hidden while a profile is drawn, and in an assembly). */
  showDatums(show: boolean): void {
    if (this.datumGroup.visible !== show) {
      this.datumGroup.visible = show;
      this.needsRender = true;
    }
  }

  /** The reference plane or axis under the pointer, and the one whose feature is open: both drawn stronger. */
  setDatumHover(id: string | null): void {
    if (id === this.datumHover) return;
    this.datumHover = id;
    this.paintDatums();
  }

  setDatumLit(id: string | null): void {
    if (id === this.datumLit) return;
    this.datumLit = id;
    this.paintDatums();
  }

  private paintDatums(): void {
    for (const o of this.datumGroup.children) {
      const on = o.userData.datum === this.datumHover || o.userData.datum === this.datumLit;
      if (o instanceof THREE.Mesh) {
        (o.material as THREE.MeshBasicMaterial).opacity = on ? 0.16 : 0.04;
        ((o.children[0] as THREE.LineLoop).material as THREE.LineBasicMaterial).opacity = on ? 1 : 0.5;
      } else if (o instanceof THREE.Line) (o.material as THREE.LineBasicMaterial).opacity = on ? 1 : 0.6;
    }
    this.needsRender = true;
  }

  /** Move the base planes with the part: a part rolled back above an Orient is shown with the planes it was built on. */
  placeBasePlanes(places: Place[]): void {
    const o = placePoint([0, 0, 0], places);
    const [ex, ey, ez] = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[]).map((e) => placeDir(e, places));
    this.planeGroup.matrixAutoUpdate = false;
    this.planeGroup.matrix.set(ex[0], ey[0], ez[0], o[0], ex[1], ey[1], ez[1], o[1], ex[2], ey[2], ez[2], o[2], 0, 0, 0, 1);
    this.planeGroup.matrixWorldNeedsUpdate = true;
    this.needsRender = true;
  }

  showBasePlanes(show: boolean): void {
    if (this.planeGroup.visible !== show) {
      this.planeGroup.visible = show;
      this.needsRender = true;
    }
  }

  /** Grid drawn in a sketch plane while sketching (null to remove). */
  setSketchGrid(frame: Frame | null, step = 10, extent = 200): void {
    if (this.sketchGrid) {
      this.scene.remove(this.sketchGrid);
      this.sketchGrid = null;
    }
    this.gridGroup.visible = !frame;
    if (frame) {
      const half = Math.ceil(extent / step) * step;
      const minor: number[] = [];
      const major: number[] = [];
      const w = (u: number, v: number) => [
        frame.o[0] + frame.x[0] * u + frame.y[0] * v,
        frame.o[1] + frame.x[1] * u + frame.y[1] * v,
        frame.o[2] + frame.x[2] * u + frame.y[2] * v,
      ];
      for (let v = -half; v <= half + 1e-9; v += step) {
        const k = Math.round(v / step);
        const target = k === 0 ? null : k % 5 === 0 ? major : minor;
        if (!target) continue;
        target.push(...w(v, -half), ...w(v, half), ...w(-half, v), ...w(half, v));
      }
      const mk = (pts: number[], color: number, opacity: number) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
        const l = new THREE.LineSegments(
          g,
          new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false }),
        );
        l.renderOrder = 3;
        return l;
      };
      const group = new THREE.Group();
      group.add(mk(minor, 0x4c6ef5, 0.1), mk(major, 0x4c6ef5, 0.22));
      group.add(mk([...w(-half, 0), ...w(half, 0)], COLORS.axisX, 0.6));
      group.add(mk([...w(0, -half), ...w(0, half)], COLORS.axisY, 0.6));
      this.sketchGrid = group;
      this.scene.add(group);
    }
    this.needsRender = true;
  }

  // ---------- part display ----------

  private makeLineMaterial(color: number, width: number, depthTest = true): LineMaterial {
    const m = new LineMaterial({ color, linewidth: width, depthTest, transparent: !depthTest });
    m.clippingPlanes = this.activeClip();
    m.resolution.set(this.dom.clientWidth, this.dom.clientHeight);
    this.lineMaterials.push(m);
    return m;
  }

  setResult(result: BuildResult | null, opts: { ghost?: boolean } = {}): void {
    this.ghost = !!opts.ghost;
    this.lastResult = result;
    this.capMesh = null;
    this.partGroup.clear();
    this.studyMesh?.parent?.remove(this.studyMesh);
    this.studyMesh?.geometry.dispose();
    this.studyMesh = null;
    this.mesh?.geometry.dispose();
    this.edgeLines?.geometry.dispose();
    this.hoverLines?.geometry.dispose();
    this.selectLines?.geometry.dispose();
    this.mesh = null;
    this.bodyMesh = null;
    this.edgeLines = this.hoverLines = this.selectLines = null;
    this.lineMaterials = [];
    this.faces.clear();
    this.edges.clear();
    this.faceVertexRange.clear();
    this.meshData = result?.mesh ?? null;
    this.hover = null;
    this.needsRender = true;
    this.applyLighting();
    if (!result || !result.mesh) return;

    for (const f of result.faces) this.faces.set(f.id, f);
    for (const e of result.edges) this.edges.set(e.id, e);
    const md = result.mesh;

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(md.positions, 3));
    geom.setAttribute("normal", new THREE.BufferAttribute(md.normals, 3));
    const colors = new Float32Array(md.positions.length);
    const showy = this.quick && !this.ghost; // a ghost behind a profile keeps the working look
    const look = showy ? (this.partLook ?? PLAIN_LOOK) : null;
    this.baseColor = look ? new THREE.Color(look.color) : BASE_COLOR.clone();
    for (let i = 0; i < colors.length; i += 3) {
      colors[i] = this.baseColor.r;
      colors[i + 1] = this.baseColor.g;
      colors[i + 2] = this.baseColor.b;
    }
    geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geom.setIndex(new THREE.BufferAttribute(md.indices, 1));
    geom.computeBoundingSphere();
    for (const g of md.faceGroups) {
      let lo = Infinity;
      let hi = -1;
      for (let i = g.start; i < g.start + g.count; i++) {
        const v = md.indices[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      this.faceVertexRange.set(g.faceId, [lo, hi]);
    }
    const seeThrough = this.ghost || (look?.opacity ?? 1) < 1;
    if (look?.marks) addMarks(geom, md, result.faces);
    const clear = !this.ghost && look && (look.opacity ?? 1) < 1;
    const mat = (clear ? glassMaterial(look, geom) : look?.marks ? machinedMaterial : (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p))({
      vertexColors: true,
      metalness: look?.metalness ?? WORK_FINISH.metalness,
      roughness: look?.roughness ?? WORK_FINISH.roughness,
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: 1.5,
      side: THREE.DoubleSide,
      transparent: seeThrough,
      opacity: this.ghost ? 0.45 : (look?.opacity ?? 1),
      depthWrite: !this.ghost,
    });
    mat.clippingPlanes = this.activeClip();
    mat.clipShadows = true;
    this.mesh = new THREE.Mesh(geom, mat);
    // Picking searches a tree of the triangles: a part of a million triangles answers the pointer at once. A large
    // part gets the tree just after the first frame is drawn (until then the pick goes triangle by triangle).
    this.mesh.raycast = treeRaycast;
    if ((geom.index?.count ?? 0) > 30000) {
      const g = geom as TreeGeometry;
      window.setTimeout(() => {
        if (this.mesh?.geometry === g) growTree(g);
      }, 50);
    }
    this.mesh.castShadow = showy; // glass too: the pale shadow of glass comes from glassLight
    this.mesh.receiveShadow = showy;
    this.partGroup.add(this.mesh);
    // A surface body has no inside: the section cuts the body but fills nothing (the count of faces needs a closed solid).
    if (this.activeClip().length && !result.surface) this.buildCap(geom);

    // Edges of the part; seams of closed surfaces are left out.
    const pts: number[] = [];
    for (const g of md.edgeGroups) {
      if (this.edges.get(g.edgeId)?.seam) continue;
      for (let i = g.start * 3; i < (g.start + g.count) * 3; i++) pts.push(md.lines[i]);
    }
    if (pts.length && !showy) {
      const lg = new LineSegmentsGeometry();
      lg.setPositions(pts);
      this.edgeLines = new LineSegments2(lg, this.makeLineMaterial(COLORS.edge, this.ghost ? 1 : 1.35));
      if (this.ghost) {
        this.edgeLines.material.transparent = true;
        this.edgeLines.material.opacity = 0.5;
      }
      this.partGroup.add(this.edgeLines);
    }

    if (result.bbox) {
      const d = Math.hypot(
        result.bbox.max[0] - result.bbox.min[0],
        result.bbox.max[1] - result.bbox.min[1],
        result.bbox.max[2] - result.bbox.min[2],
      );
      const extent = Math.max(50, ...result.bbox.max.map(Math.abs), ...result.bbox.min.map(Math.abs)) * 1.6;
      if (Math.abs(d - this.bboxDiag) / this.bboxDiag > 0.3) {
        this.bboxDiag = d;
        this.buildGrid(extent);
      }
      this.setDepthSphere(new THREE.Box3(new THREE.Vector3(...result.bbox.min), new THREE.Vector3(...result.bbox.max)));
    }
    this.applyHighlights();
    if (this.studyData) this.drawStudyMesh();
  }

  /** Paint faces in colors of their own (CSS colors), under the selection and the hover. An empty list clears them. */
  setFaceMarks(marks: { id: number; color: string }[]): void {
    this.faceTints = marks.map((m) => ({ id: m.id, color: new THREE.Color(m.color) }));
    this.applyHighlights();
  }

  /**
   * Show the results of an analysis in place of the part: triangles with a color at each vertex (sRGB, 0 to 1). The
   * part, its edges and any section cap are hidden while the results show; null brings the part back.
   */
  setStudyMesh(data: { positions: Float32Array; indices: Uint32Array; colors: Float32Array } | null): void {
    this.studyData = data;
    this.drawStudyMesh();
  }

  /** New positions of the vertices of the study mesh (a mode shape moving), in the order given to setStudyMesh. */
  moveStudyMesh(positions: Float32Array): void {
    const attr = this.studyMesh?.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
    if (!attr || attr.array.length !== positions.length) return;
    (attr.array as Float32Array).set(positions);
    attr.needsUpdate = true;
    this.dirty = true;
  }

  /** New colors of the vertices of the study mesh, in linear light (0 to 1), in the order given to setStudyMesh. */
  paintStudyMesh(linear: Float32Array): void {
    const attr = this.studyMesh?.geometry.getAttribute("color") as THREE.BufferAttribute | undefined;
    if (!attr || attr.array.length !== linear.length) return;
    (attr.array as Float32Array).set(linear);
    attr.needsUpdate = true;
    this.dirty = true;
  }

  private drawStudyMesh(): void {
    if (this.studyMesh) {
      this.studyMesh.parent?.remove(this.studyMesh);
      this.studyMesh.geometry.dispose();
      (this.studyMesh.material as THREE.Material).dispose();
      this.studyMesh = null;
    }
    const d = this.studyData;
    // The results show in place of the part, or of the placed parts of an assembly.
    const host = this.asmGroup.visible ? this.asmGroup : this.partGroup;
    for (const g of [this.partGroup, this.asmGroup])
      for (const c of g.children) {
        if (d && g === host && c.visible) {
          c.visible = false;
          c.userData.studyHid = true;
        } else if ((!d || g !== host) && c.userData.studyHid) {
          c.visible = true;
          delete c.userData.studyHid;
        }
      }
    this.needsRender = true;
    this.dirty = true;
    if (!d) return;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(d.positions, 3));
    const lin = new Float32Array(d.colors.length);
    const c = new THREE.Color();
    for (let i = 0; i < lin.length; i += 3) {
      c.setRGB(d.colors[i], d.colors[i + 1], d.colors[i + 2], THREE.SRGBColorSpace);
      lin[i] = c.r;
      lin[i + 1] = c.g;
      lin[i + 2] = c.b;
    }
    geom.setAttribute("color", new THREE.BufferAttribute(lin, 3));
    geom.setIndex(new THREE.BufferAttribute(d.indices, 1));
    geom.computeVertexNormals();
    geom.computeBoundingSphere();
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    mat.clippingPlanes = this.activeClip();
    this.studyMesh = new THREE.Mesh(geom, mat);
    this.studyMesh.raycast = () => {};
    // A moving mode shape leaves the bounds computed for the shape as first drawn.
    this.studyMesh.frustumCulled = false;
    host.add(this.studyMesh);
  }

  /** The clipping planes in force: none while the part is shown as a ghost behind a sketch. */
  private activeClip(): THREE.Plane[] {
    return this.section && !this.ghost ? [this.clipPlane] : [];
  }

  /**
   * Fill the cut face of a section. Back faces add one to the stencil buffer and front
   * faces take one away, so the count is nonzero exactly where the cutting plane lies
   * inside the solid; the cap is drawn only there.
   */
  private buildCap(geom: THREE.BufferGeometry): void {
    for (const [side, op] of [
      [THREE.BackSide, THREE.IncrementWrapStencilOp],
      [THREE.FrontSide, THREE.DecrementWrapStencilOp],
    ] as const) {
      const m = new THREE.MeshBasicMaterial({ side, colorWrite: false, depthWrite: false, depthTest: false });
      m.clippingPlanes = [this.clipPlane];
      m.stencilWrite = true;
      m.stencilFunc = THREE.AlwaysStencilFunc;
      m.stencilFail = m.stencilZFail = m.stencilZPass = op;
      const sm = new THREE.Mesh(geom, m);
      sm.renderOrder = 1;
      this.partGroup.add(sm);
    }
    const capMat = this.capMaterial();
    const size = this.bboxDiag * 4 + 100;
    this.capMesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), capMat);
    this.capMesh.renderOrder = 2;
    // The part is drawn in vertex colors on a white material: the cut face takes the base color of the part.
    this.capMesh.onBeforeRender = () => this.mesh && finishCap(capMat, this.mesh.material as THREE.MeshStandardMaterial, this.baseColor);
    this.capMesh.onAfterRender = (renderer) => renderer.clearStencil();
    this.partGroup.add(this.capMesh);
    this.placeCap();
  }

  /**
   * The cut face of a part in the section view, drawn on the plane where the stencil count of the part is nonzero, in
   * the color of the part, flat (unlit), so that a cut face reads as cut. Where drawn (or hidden behind a nearer face),
   * the count goes back to zero, so the stencil passes of the next part start from zero.
   */
  private capMaterial(): THREE.MeshBasicMaterial {
    const m = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    m.stencilWrite = true;
    m.stencilRef = 0;
    m.stencilFunc = THREE.NotEqualStencilFunc;
    m.stencilFail = m.stencilZFail = m.stencilZPass = THREE.ReplaceStencilOp;
    return m;
  }

  private capTurn = new THREE.Quaternion();
  private capCenter = new THREE.Vector3();
  private capPlace = new THREE.Matrix4();
  private capFoot = new THREE.Vector3();
  private capSize = new THREE.Vector3();

  /**
   * The square of the cut face of a part: on the plane, at the foot of the center of the sphere around the part, as
   * wide as the sphere. The cut face of the part lies within that square.
   */
  private capMatrix(center: THREE.Vector3, radius: number, into: THREE.Matrix4): THREE.Matrix4 {
    const p = this.clipPlane;
    this.capTurn.setFromUnitVectors(Z_AXIS, p.normal);
    this.capFoot.copy(center).addScaledVector(p.normal, -p.distanceToPoint(center));
    this.capSize.set(2 * radius, 2 * radius, 1);
    return into.compose(this.capFoot, this.capTurn, this.capSize);
  }

  private placeCap(): void {
    if (!this.capMesh) return;
    const n = this.clipPlane.normal;
    const center = this.boundsPoints().center;
    this.clipPlane.projectPoint(center, this.capMesh.position);
    this.capMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  }

  /** Show the part cut by a plane normal to an axis, or pass null to show the whole part. */
  setSection(sec: Section | null): void {
    const was = !!this.section;
    this.section = sec;
    if (sec) {
      const i = "xyz".indexOf(sec.axis);
      const sign = sec.flip ? 1 : -1;
      // Three.js keeps the side where normal . p + constant > 0.
      this.clipPlane.normal.set(i === 0 ? sign : 0, i === 1 ? sign : 0, i === 2 ? sign : 0);
      this.clipPlane.constant = -sign * sec.offset;
    }
    if (was !== !!sec) {
      this.setResult(this.lastResult, { ghost: this.ghost });
      if (this.asmGroup.visible) this.setAssembly(this.lastPlaced); // the placed parts take or drop the cut
    } else this.placeCap();
    this.needsRender = true;
  }

  getSection(): Section | null {
    return this.section;
  }

  /** True if the point is hidden by the section. */
  private clipped(p: THREE.Vector3): boolean {
    return this.activeClip().length > 0 && this.clipPlane.distanceToPoint(p) < -1e-6;
  }

  /** True if a world point is hidden by the section view (used by the measure tool). */
  isClipped(p: V3): boolean {
    return this.clipped(new THREE.Vector3(p[0], p[1], p[2]));
  }

  setSelection(sel: Sel[]): void {
    this.selection = sel.slice();
    this.applyHighlights();
  }

  /** Tint the faces of one body (the list of bodies hovers over it); none clears. */
  setBodyHighlight(faces: number[]): void {
    if (!faces.length && !this.bodyFaces.length) return;
    this.bodyFaces = faces.slice();
    if (this.bodyMesh) {
      this.partGroup.remove(this.bodyMesh);
      this.bodyMesh.geometry.dispose();
      this.bodyMesh = null;
    }
    const md = this.meshData;
    if (faces.length && this.mesh && md) {
      const want = new Set(faces);
      const idx: number[] = [];
      for (const g of md.faceGroups) if (want.has(g.faceId)) for (let i = g.start; i < g.start + g.count; i++) idx.push(md.indices[i]);
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", this.mesh.geometry.getAttribute("position"));
      geom.setAttribute("normal", this.mesh.geometry.getAttribute("normal"));
      geom.setIndex(idx);
      const m = this.mesh.material as THREE.MeshStandardMaterial;
      const mat = new THREE.MeshStandardMaterial({ color: SELECT_COLOR, metalness: m.metalness, roughness: m.roughness, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide });
      mat.clippingPlanes = this.activeClip();
      this.bodyMesh = new THREE.Mesh(geom, mat);
      this.bodyMesh.raycast = () => {};
      this.partGroup.add(this.bodyMesh);
    }
    this.applyHighlights();
  }

  setHover(h: Sel | null, plane: BasePlane | null = null): void {
    const same = (h === null && this.hover === null) || (h && this.hover && h.kind === this.hover.kind && h.id === this.hover.id);
    if (same && plane === this.hoverPlane) return;
    this.hover = h;
    this.hoverPlane = plane;
    for (const m of this.planeMeshes) {
      (m.material as THREE.MeshBasicMaterial).opacity = m.userData.plane === plane ? 0.28 : 0.1;
    }
    this.applyHighlights();
  }

  private edgePoints(ids: number[]): number[] {
    const md = this.meshData;
    const pts: number[] = [];
    if (!md) return pts;
    const want = new Set(ids);
    for (const g of md.edgeGroups) {
      if (!want.has(g.edgeId)) continue;
      for (let i = g.start * 3; i < (g.start + g.count) * 3; i++) pts.push(md.lines[i]);
    }
    return pts;
  }

  private applyHighlights(): void {
    this.dirty = true;
    if (!this.mesh) return;
    const colors = this.mesh.geometry.getAttribute("color") as THREE.BufferAttribute;
    const arr = colors.array as Float32Array;
    const paint = (id: number, c: THREE.Color) => {
      const r = this.faceVertexRange.get(id);
      if (!r) return;
      for (let v = r[0]; v <= r[1]; v++) {
        arr[3 * v] = c.r;
        arr[3 * v + 1] = c.g;
        arr[3 * v + 2] = c.b;
      }
    };
    this.faceVertexRange.forEach((_, id) => paint(id, this.baseColor));
    if (this.printView && !this.ghost) {
      // Faces with a thin wall behind, then the surfaces that hang over the bed (each vertex by its own normal, so a
      // curved face is tinted only where the face leans too far).
      for (const id of this.printView.thin) paint(id, THIN_COLOR);
      const pos = this.mesh.geometry.getAttribute("position").array as Float32Array;
      const nor = this.mesh.geometry.getAttribute("normal").array as Float32Array;
      const d = this.printView.down;
      let bed = -Infinity;
      for (let i = 0; i < pos.length; i += 3) bed = Math.max(bed, pos[i] * d.x + pos[i + 1] * d.y + pos[i + 2] * d.z);
      for (let i = 0; i < pos.length; i += 3) {
        if (nor[i] * d.x + nor[i + 1] * d.y + nor[i + 2] * d.z <= this.printView.limit) continue;
        if (pos[i] * d.x + pos[i + 1] * d.y + pos[i + 2] * d.z >= bed - 0.02) continue; // on the bed
        arr[i] = OVERHANG_COLOR.r;
        arr[i + 1] = OVERHANG_COLOR.g;
        arr[i + 2] = OVERHANG_COLOR.b;
      }
    }
    for (const m of this.faceTints) paint(m.id, m.color);
    for (const s of this.selection) if (s.kind === "face") paint(s.id, SELECT_COLOR);
    if (this.hover?.kind === "face") {
      const selected = this.selection.some((s) => s.kind === "face" && s.id === this.hover!.id);
      paint(this.hover.id, selected ? SELECT_COLOR.clone().lerp(HOVER_COLOR, 0.35) : HOVER_COLOR);
    }
    colors.needsUpdate = true;

    const setLines = (current: LineSegments2 | null, ids: number[], color: number, width: number): LineSegments2 | null => {
      if (current) {
        this.partGroup.remove(current);
        current.geometry.dispose();
      }
      const pts = this.edgePoints(ids);
      if (!pts.length) return null;
      const lg = new LineSegmentsGeometry();
      lg.setPositions(pts);
      const l = new LineSegments2(lg, this.makeLineMaterial(color, width, false));
      l.renderOrder = 10;
      this.partGroup.add(l);
      return l;
    };
    this.selectLines = setLines(
      this.selectLines,
      this.selection.filter((s) => s.kind === "edge").map((s) => s.id),
      COLORS.select,
      3.5,
    );
    this.hoverLines = setLines(this.hoverLines, this.hover?.kind === "edge" ? [this.hover.id] : [], COLORS.hover, 3.5);
  }

  // ---------- picking ----------

  private ndc(clientX: number, clientY: number): THREE.Vector2 {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  }

  /** The point of the part, or of a placed part, under the pointer, if any. */
  surfaceAt(clientX: number, clientY: number): V3 | null {
    if (this.asmGroup.visible) return this.pickPlaced(clientX, clientY)?.point ?? null;
    if (!this.mesh || !this.mesh.visible || !this.partGroup.visible) return null;
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const hit = this.raycaster.intersectObject(this.mesh, false).find((x) => !this.clipped(x.point));
    return hit ? (hit.point.toArray() as V3) : null;
  }

  /** Where the last press of the pointer was, and the point the view turns about while the pointer drags. */
  private downAt: [number, number] | null = null;
  private pivot: { p: THREE.Vector3; ndc: THREE.Vector3 } | null = null;

  /** The middle button rolls the view about the line of sight (true) or zooms (false, the three.js default). */
  get middleRolls(): boolean {
    return this.controls.mouseButtons.MIDDLE !== THREE.MOUSE.DOLLY;
  }

  set middleRolls(on: boolean) {
    // null is no action: OrbitControls leaves the middle button to listenForRoll.
    this.controls.mouseButtons.MIDDLE = on ? null : THREE.MOUSE.DOLLY;
  }

  /**
   * A drag with the middle button, when it rolls: the view turns about the line of sight through the middle of the
   * view, by the angle the pointer sweeps about that middle, so the model follows the pointer like a dial. The roll
   * sets the direction that is up on screen, and later turns of the view are about that direction; a standard view
   * or a view normal to a sketch puts Z up again.
   */
  private listenForRoll(dom: HTMLElement): void {
    let last: number | null = null;
    const angle = (ev: PointerEvent): number => {
      const r = dom.getBoundingClientRect();
      return Math.atan2(r.top + r.height / 2 - ev.clientY, ev.clientX - r.left - r.width / 2);
    };
    dom.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 1 || !this.middleRolls || !this.controls.enabled) return;
      ev.preventDefault();
      last = angle(ev);
      dom.setPointerCapture(ev.pointerId);
    });
    dom.addEventListener("pointermove", (ev) => {
      if (last === null) return;
      const a = angle(ev);
      // The sweep since the last step, counterclockwise on screen, kept within a half turn.
      const da = Math.atan2(Math.sin(a - last), Math.cos(a - last));
      last = a;
      if (da) this.roll(da);
    });
    const end = (ev: PointerEvent) => {
      if (last === null) return;
      last = null;
      if (dom.hasPointerCapture(ev.pointerId)) dom.releasePointerCapture(ev.pointerId);
    };
    dom.addEventListener("pointerup", end);
    dom.addEventListener("pointercancel", end);
    // A click of the middle button would otherwise paste on Linux, or start the browser's autoscroll.
    dom.addEventListener("auxclick", (ev) => this.middleRolls && ev.button === 1 && ev.preventDefault());
  }

  /** Turn the model on screen by `da` radians, counterclockwise for positive `da`, about the line of sight. */
  roll(da: number): void {
    this.camera.updateMatrixWorld();
    const toViewer = this.camera.position.clone().sub(this.controls.target).normalize();
    // The up of the screen as it is now, not camera.up, which lies along the line of sight in a view from the top.
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    // The camera turns the other way to the model.
    up.applyAxisAngle(toViewer, -da);
    this.setUp(up.toArray() as V3);
    this.dirty = true;
    this.onCameraChange?.();
  }

  /** At the start of a turn of the view: the point under the pointer becomes the center of the turn. */
  private startPivot(): void {
    this.pivot = null;
    // OrbitControls keeps its state out of its types: 0 is a turn (ROTATE), not a pan or a zoom.
    if ((this.controls as unknown as { state: number }).state !== 0 || !this.downAt) return;
    const at = this.surfaceAt(this.downAt[0], this.downAt[1]);
    if (!at) return;
    const p = new THREE.Vector3(...at);
    // The center of the view moves along the line of sight to the depth of the point, which leaves the view as it was.
    const fwd = new THREE.Vector3();
    this.camera.getWorldDirection(fwd);
    const along = fwd.multiplyScalar(p.clone().sub(this.controls.target).dot(fwd));
    this.controls.target.add(along);
    this.camera.position.add(along);
    this.camera.updateMatrixWorld();
    this.pivot = { p, ndc: p.clone().project(this.camera) };
  }

  /** After each step of the turn: shift the view across the screen so that the center of the turn stays put. */
  private holdPivot(): void {
    const pv = this.pivot!;
    this.camera.updateMatrixWorld();
    const now = pv.p.clone().project(this.camera);
    const want = new THREE.Vector3(pv.ndc.x, pv.ndc.y, now.z).unproject(this.camera);
    const shift = pv.p.clone().sub(want);
    if (shift.lengthSq() === 0) return;
    this.camera.position.add(shift);
    this.controls.target.add(shift);
    this.camera.updateMatrixWorld();
  }

  pick(clientX: number, clientY: number, want: { faces?: boolean; edges?: boolean; planes?: boolean; datums?: boolean }): Pick | null {
    const ndc = this.ndc(clientX, clientY);
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.camera);
    const md = this.meshData;
    let faceHit: { id: number; point: THREE.Vector3; distance: number } | null = null;
    if (this.mesh && md) {
      const hits = this.raycaster.intersectObject(this.mesh, false).filter((x) => !this.clipped(x.point));
      if (hits.length) {
        const h = hits[0];
        const tri = (h.faceIndex ?? 0) * 3;
        const g = md.faceGroups.find((fg) => tri >= fg.start && tri < fg.start + fg.count);
        if (g) faceHit = { id: g.faceId, point: h.point.clone(), distance: h.distance };
      }
    }

    if (want.edges && md) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const mx = clientX - rect.left;
      const my = clientY - rect.top;
      const px = this.edgeScreen(md, rect);
      // The edges within 7 pixels of the pointer, nearest first. The nearest edge that is not hidden behind the part
      // wins: an edge on the far side, nearer on screen, does not hide an edge in view.
      const near: { id: number; d: number; i: number; t: number }[] = [];
      for (const g of md.edgeGroups) {
        if (this.edges.get(g.edgeId)?.seam) continue;
        for (let i = g.start; i < g.start + g.count; i += 2) {
          const ax = px[2 * i], ay = px[2 * i + 1], bx = px[2 * i + 2], by = px[2 * i + 3];
          if (mx < Math.min(ax, bx) - 7 || mx > Math.max(ax, bx) + 7 || my < Math.min(ay, by) - 7 || my > Math.max(ay, by) + 7) continue;
          const dx = bx - ax;
          const dy = by - ay;
          const l2 = dx * dx + dy * dy;
          const t = Math.max(0, Math.min(1, l2 > 0 ? ((mx - ax) * dx + (my - ay) * dy) / l2 : 0));
          const d = Math.hypot(mx - (ax + t * dx), my - (ay + t * dy));
          if (d < 7) near.push({ id: g.edgeId, d, i, t });
        }
      }
      near.sort((p, q) => p.d - q.d);
      const tol = Math.max(1e-3 * this.bboxDiag, 6 / this.pixelsPerUnit());
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      for (const c of near) {
        a.fromArray(md.lines, c.i * 3);
        b.fromArray(md.lines, c.i * 3 + 3);
        const point = a.clone().lerp(b, c.t);
        if (this.clipped(point)) continue;
        // An edge behind the part is hidden: the face under the pointer is nearer.
        const depth = point.clone().sub(this.raycaster.ray.origin).dot(this.raycaster.ray.direction);
        if (!faceHit || depth <= faceHit.distance + tol) return { kind: "edge", id: c.id, point: point.toArray() as V3 };
      }
    }
    // A reference plane in front of the part. One that lies on a face of the part is picked where the square
    // reaches past the part.
    if (want.datums && this.datumGroup.visible && this.furniture.visible) {
      const hit = this.raycaster.intersectObjects(this.datumMeshes, false).find((x) => !this.clipped(x.point));
      const tol = 1e-3 * this.bboxDiag;
      if (hit && (!faceHit || hit.distance < faceHit.distance - tol)) return { kind: "datum", id: hit.object.userData.datum };
    }
    if (want.faces && faceHit) return { kind: "face", id: faceHit.id, point: faceHit.point.toArray() as V3 };
    if (want.planes && this.planeGroup.visible && !faceHit) {
      const hits = this.raycaster.intersectObjects(this.planeMeshes, false);
      if (hits.length) return { kind: "plane", name: hits[0].object.userData.plane };
    }
    return null;
  }

  /** Where each point of the edge lines of the part is on screen, in pixels from the top left of the view; kept while the view stays still. */
  private edgeScreen(md: MeshData, rect: DOMRect): Float32Array {
    const key = `${rect.width},${rect.height},${this.camera.projectionMatrix.elements.join(",")},${this.camera.matrixWorldInverse.elements.join(",")}`;
    if (this.edgePx?.md === md && this.edgePx.key === key) return this.edgePx.px;
    const n = md.lines.length / 3;
    const px = new Float32Array(2 * n);
    const v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      v.fromArray(md.lines, 3 * i).project(this.camera);
      px[2 * i] = ((v.x + 1) / 2) * rect.width;
      px[2 * i + 1] = ((1 - v.y) / 2) * rect.height;
    }
    this.edgePx = { md, key, px };
    return px;
  }
  private edgePx: { md: MeshData; key: string; px: Float32Array } | null = null;

  faceMeta(id: number): FaceMeta | undefined {
    return this.faces.get(id);
  }

  /** The corners of the triangles of a face of the part, for the extent of a grid laid on the face. */
  facePoints(id: number): V3[] {
    const md = this.meshData;
    const g = md?.faceGroups.find((q) => q.faceId === id);
    if (!md || !g) return [];
    const out: V3[] = [];
    for (let k = g.start; k < g.start + g.count; k++) {
      const i = md.indices[k];
      out.push([md.positions[3 * i], md.positions[3 * i + 1], md.positions[3 * i + 2]]);
    }
    return out;
  }
  edgeMeta(id: number): EdgeMeta | undefined {
    return this.edges.get(id);
  }

  // ---------- coordinates ----------

  pixelsPerUnit(): number {
    return (this.dom.clientHeight / (this.camera.top - this.camera.bottom)) * this.camera.zoom;
  }

  /** World point to pixel coordinates within the viewport. */
  project(p: V3): V2 {
    const v = new THREE.Vector3(p[0], p[1], p[2]).project(this.camera);
    return [((v.x + 1) / 2) * this.dom.clientWidth, ((1 - v.y) / 2) * this.dom.clientHeight];
  }

  /** Point where the view ray through a pixel meets a sketch plane, in sketch coordinates. */
  rayToPlane(clientX: number, clientY: number, frame: Frame): V2 | null {
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const o = this.raycaster.ray.origin.toArray() as V3;
    const d = this.raycaster.ray.direction.toArray() as V3;
    const denom = dot(d, frame.n);
    if (Math.abs(denom) < 1e-6) return null;
    const t = dot(sub(frame.o, o), frame.n) / denom;
    const p: V3 = [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
    const rel = sub(p, frame.o);
    return [dot(rel, frame.x), dot(rel, frame.y)];
  }

  /** Unit vector from the scene toward the camera. */
  viewDirection(): V3 {
    const v = new THREE.Vector3();
    this.camera.getWorldDirection(v);
    return [-v.x, -v.y, -v.z];
  }

  // ---------- camera ----------

  private resize(): void {
    const w = Math.max(1, this.dom.clientWidth);
    const h = Math.max(1, this.dom.clientHeight);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    const halfH = 100;
    const halfW = (halfH * w) / h;
    this.camera.left = -halfW;
    this.camera.right = halfW;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();
    for (const m of this.lineMaterials) m.resolution.set(w, h);
    for (const grp of [this.asmGroup, this.contextGroup]) grp.traverse((o) => void ((o as LineSegments2).isLineSegments2 && (o as LineSegments2).material.resolution.set(w, h)));
    this.needsRender = true;
    this.onCameraChange?.();
  }

  private animateTo(dir: THREE.Vector3, target: THREE.Vector3, zoom: number, ms = 380): void {
    this.tween = {
      t0: performance.now(),
      dur: ms,
      from: this.camera.position.clone().sub(this.controls.target).normalize(),
      to: dir.clone().normalize(),
      zoom0: this.camera.zoom,
      zoom1: zoom,
      target0: this.controls.target.clone(),
      target1: target.clone(),
    };
  }

  /** Zoom that fits a set of world points into the viewport when seen along `dir`. */
  /** Pixels on the right of the viewport covered by a panel; fitted views stay clear of it. */
  rightInset = 0;
  /** Pixels the user has added to the width of the inspector (negative if narrower); added to a rightInset that is set. */
  rightExtra = 0;
  private get inset(): number {
    return this.rightInset ? Math.max(0, this.rightInset + this.rightExtra) : 0;
  }

  private fitZoom(dir: THREE.Vector3, target: THREE.Vector3, points: THREE.Vector3[], margin = 1.35): number {
    const z = dir.clone().normalize();
    const up = Math.abs(z.z) > 0.999 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
    const x = new THREE.Vector3().crossVectors(up, z).normalize();
    const y = new THREE.Vector3().crossVectors(z, x);
    let mx = 1e-6;
    let my = 1e-6;
    for (const p of points) {
      const d = p.clone().sub(target);
      mx = Math.max(mx, Math.abs(d.dot(x)));
      my = Math.max(my, Math.abs(d.dot(y)));
    }
    const halfH = this.camera.top;
    const usable = Math.max(0.4, 1 - this.inset / Math.max(1, this.dom.clientWidth));
    const halfW = this.camera.right * usable;
    return Math.min(halfW / (mx * margin), halfH / (my * margin));
  }

  /** Shift a view target so the content is centered in the part of the viewport not covered by a panel. */
  private insetTarget(dir: THREE.Vector3, target: THREE.Vector3, zoom: number): THREE.Vector3 {
    if (!this.inset) return target;
    const z = dir.clone().normalize();
    const up = Math.abs(z.z) > 0.999 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
    const x = new THREE.Vector3().crossVectors(up, z).normalize();
    const worldPerPx = (this.camera.top - this.camera.bottom) / zoom / Math.max(1, this.dom.clientHeight);
    return target.clone().addScaledVector(x, (this.inset / 2) * worldPerPx);
  }

  private boundsPoints(): { center: THREE.Vector3; points: THREE.Vector3[] } {
    if (this.movieBounds) return this.movieBounds;
    const box = new THREE.Box3();
    const asmBox = this.asmGroup.visible ? this.placedBox() : null;
    if (asmBox) {
      box.copy(asmBox);
    } else if (this.mesh) {
      this.mesh.geometry.computeBoundingBox();
      box.copy(this.mesh.geometry.boundingBox!);
      if (this.printView) box.applyMatrix4(this.partGroup.matrix); // the part as laid on the print bed
    } else {
      box.set(new THREE.Vector3(-70, -70, -40), new THREE.Vector3(70, 70, 70));
    }
    const c = box.getCenter(new THREE.Vector3());
    const pts: THREE.Vector3[] = [];
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) pts.push(new THREE.Vector3(x, y, z));
    return { center: c, points: pts };
  }

  fit(animate = true): void {
    const { center, points } = this.boundsPoints();
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const zoom = this.fitZoom(dir, center, points);
    const tgt = this.insetTarget(dir, center, zoom);
    if (animate) this.animateTo(dir, tgt, zoom);
    else this.jumpTo(dir, tgt, zoom);
  }

  private jumpTo(dir: THREE.Vector3, target: THREE.Vector3, zoom: number): void {
    this.tween = null;
    this.controls.target.copy(target);
    this.camera.position.copy(target).addScaledVector(dir.clone().normalize(), 1000);
    this.camera.zoom = zoom;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.needsRender = true;
    this.onCameraChange?.();
  }

  /** Standard views. */
  view(name: "iso" | "front" | "back" | "top" | "bottom" | "right" | "left", animate = true): void {
    const e = 1e-3;
    const dirs: Record<string, [number, number, number]> = {
      iso: [1, -1.25, 0.9],
      front: [0, -1, 0],
      back: [0, 1, 0],
      right: [1, 0, 0],
      left: [-1, 0, 0],
      top: [0, -e, 1],
      bottom: [0, -e, -1],
    };
    const dir = new THREE.Vector3(...dirs[name]).normalize();
    this.setUp([0, 0, 1]); // the standard views are those of the part itself
    const { center, points } = this.boundsPoints();
    const zoom = this.fitZoom(dir, center, points);
    const tgt = this.insetTarget(dir, center, zoom);
    if (animate) this.animateTo(dir, tgt, zoom);
    else this.jumpTo(dir, tgt, zoom);
  }

  /** Look straight at a sketch plane, with the sketch x axis to the right and y up. */
  lookAtFrame(frame: Frame, extentPoints: V3[] = [], animate = true): void {
    this.setUp([0, 0, 1]);
    const n = new THREE.Vector3(...frame.n);
    const dir = n.clone();
    if (Math.abs(frame.n[2]) > 0.999) {
      dir.addScaledVector(new THREE.Vector3(...frame.y), -Math.sign(frame.n[2]) * 1e-3);
    }
    const { center, points } = this.boundsPoints();
    const pts = extentPoints.length ? extentPoints.map((p) => new THREE.Vector3(...p)) : points;
    const o = new THREE.Vector3(...frame.o);
    // Center on the part (or the given points) projected into the plane.
    const c = extentPoints.length ? pts.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(1 / pts.length) : center;
    const target = c.clone().sub(n.clone().multiplyScalar(c.clone().sub(o).dot(n)));
    const zoom = Math.min(this.fitZoom(dir, target, pts, 1.6), 40);
    const tgt = this.insetTarget(dir, target, zoom);
    if (animate) this.animateTo(dir, tgt, zoom);
    else this.jumpTo(dir, tgt, zoom);
  }

  /** Rotation that maps world axes to screen axes (for the orientation gizmo). */
  screenAxes(): { x: V2; y: V2; z: V2; depth: V3 } {
    this.camera.updateMatrixWorld();
    const q = this.camera.quaternion.clone().invert();
    const ax = (v: THREE.Vector3) => v.applyQuaternion(q);
    const x = ax(new THREE.Vector3(1, 0, 0));
    const y = ax(new THREE.Vector3(0, 1, 0));
    const z = ax(new THREE.Vector3(0, 0, 1));
    return { x: [x.x, -x.y], y: [y.x, -y.y], z: [z.x, -z.y], depth: [x.z, y.z, z.z] };
  }

  getView(): { dir: V3; target: V3; zoom: number; up: V3 } {
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    return { dir: dir.toArray() as V3, target: this.controls.target.toArray() as V3, zoom: this.camera.zoom, up: this.camera.up.toArray() as V3 };
  }

  /**
   * The direction that is up on screen and that the view orbits around: Z, except while a part of an assembly
   * is edited in place, where the part is drawn in its own frame and up is the Z of the assembly in that frame.
   */
  setUp(up: V3): void {
    const u = new THREE.Vector3(...up).normalize();
    if (u.distanceTo(this.camera.up) < 1e-9) return;
    this.camera.up.copy(u);
    // The orbit controls work in a frame where up is Y: they keep the turn from the camera's up to Y, set when they were made.
    const c = this.controls as any;
    c._quat.setFromUnitVectors(u, new THREE.Vector3(0, 1, 0));
    c._quatInverse.copy(c._quat).invert();
    this.controls.update();
    this.needsRender = true;
  }

  setView(v: { dir: V3; target: V3; zoom: number; up?: V3 }, animate = true): void {
    if (v.up) this.setUp(v.up);
    const dir = new THREE.Vector3(...v.dir);
    const target = new THREE.Vector3(...v.target);
    if (animate) this.animateTo(dir, target, v.zoom);
    else this.jumpTo(dir, target, v.zoom);
  }

  /** Show or hide the grid, axes and base planes (hidden for rendering checks). */
  setFurniture(show: boolean): void {
    this.gridGroup.visible = show;
    const axes = this.scene.getObjectByName("axes");
    if (axes) axes.visible = show;
    if (!show) this.planeGroup.visible = false;
    this.needsRender = true;
  }

  /**
   * For a picture or a frame of a movie: no grid, axes, base planes or handle, and no shadow on the ground unless
   * `shadow`. Done again before each frame: turning a section on or off, or a build that finishes, lights the
   * scene again (applyLighting), which brings the grid back.
   */
  private hideFurniture(shadow: boolean): void {
    this.furniture.visible = false;
    this.planeGroup.visible = false;
    if (this.gizmoHelper) this.gizmoHelper.visible = false;
    if (!shadow) this.ground.visible = false;
  }

  /** Read the rendered image as RGBA rows from the top (for rendering checks). */
  readPixels(): { width: number; height: number; data: Uint8ClampedArray } {
    this.draw();
    const src = this.renderer.domElement;
    const c = document.createElement("canvas");
    c.width = src.width;
    c.height = src.height;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(src, 0, 0);
    return { width: c.width, height: c.height, data: ctx.getImageData(0, 0, c.width, c.height).data };
  }

  /**
   * The view as a PNG picture: the model (and the shadow of the Render view) with no grid, axes, planes or handles,
   * trimmed to what is drawn with a small margin, `width` pixels wide (at most the largest picture the graphics card
   * can draw). The background is transparent, or the color `background`. A first pass at the size of the screen
   * finds where the part lies; the second draws only that area, at the width asked. `shadow` false leaves out the
   * shadow on the ground (the part still shades itself). Returns null if 3D graphics are not available or nothing
   * is in view.
   */
  async picture(width = 3000, shadow = true, background: string | null = null): Promise<Blob | null> {
    this.capturing = true;
    try {
      return await this.drawPicture(width, shadow, background);
    } finally {
      this.capturing = false;
    }
  }

  private async drawPicture(width: number, shadow: boolean, background: string | null): Promise<Blob | null> {
    if (this.blind) return null;
    const cssW = Math.max(1, this.dom.clientWidth);
    const cssH = Math.max(1, this.dom.clientHeight);
    const was = { ratio: this.renderer.getPixelRatio(), furniture: this.furniture.visible, planes: this.planeGroup.visible, handle: this.gizmoHelper?.visible ?? false, ground: this.ground.visible };
    const hover = this.hover;
    this.hideFurniture(shadow);
    this.hover = null;
    this.applyHighlights();
    // Each line material once: the part view keeps a list of its own, and the scene holds the same materials again.
    const found = new Set<{ resolution: THREE.Vector2; linewidth: number }>(this.lineMaterials);
    this.scene.traverse((o) => void ((o as LineSegments2).isLineSegments2 && found.add((o as LineSegments2).material)));
    const lines = [...found];
    const widths: number[] = [];
    const restore = (): void => {
      this.camera.clearViewOffset();
      this.detailScale = 1;
      this.renderer.setPixelRatio(was.ratio);
      this.renderer.setSize(cssW, cssH, false);
      lines.forEach((m, k) => {
        m.resolution.set(cssW, cssH);
        if (k < widths.length) m.linewidth = widths[k];
      });
      this.furniture.visible = was.furniture;
      this.planeGroup.visible = was.planes;
      if (this.gizmoHelper) this.gizmoHelper.visible = was.handle;
      this.ground.visible = was.ground;
      this.hover = hover;
      this.applyHighlights();
      this.needsRender = true;
    };
    try {
      // First pass, one pixel to a point of the screen: where is something drawn?
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(cssW, cssH, false);
      this.shadowStale = true;
      this.hideFurniture(shadow);
      this.draw();
      const probe = document.createElement("canvas");
      probe.width = cssW;
      probe.height = cssH;
      const pctx = probe.getContext("2d", { willReadFrequently: true })!;
      pctx.drawImage(this.renderer.domElement, 0, 0, cssW, cssH);
      const data = pctx.getImageData(0, 0, cssW, cssH).data;
      let x0 = cssW, y0 = cssH, x1 = -1, y1 = -1;
      for (let y = 0; y < cssH; y++) {
        for (let x = 0; x < cssW; x++) {
          if (data[4 * (y * cssW + x) + 3] > 2) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
        }
      }
      if (x1 < 0) return null;
      // A margin around the part, as before: 3% of the larger side.
      const pad = Math.ceil(0.03 * Math.max(x1 - x0, y1 - y0)) + 2;
      x0 = Math.max(0, x0 - pad);
      y0 = Math.max(0, y0 - pad);
      x1 = Math.min(cssW - 1, x1 + pad);
      y1 = Math.min(cssH - 1, y1 + pad);
      const w = x1 - x0 + 1;
      const h = y1 - y0 + 1;
      // Second pass: only that area, as many pixels to a point as the width asks, drawn in tiles so that no drawing
      // buffer is larger than the graphics card gives (a buffer too large was quietly made smaller, and the picture
      // held only a piece of the assembly). The picture itself stays within what a browser image can hold.
      const scale = Math.min(width / w, PICTURE_SIDE / w, PICTURE_SIDE / h, Math.sqrt(PICTURE_AREA / (w * h)));
      const outW = Math.max(1, Math.round(w * scale));
      const outH = Math.max(1, Math.round(h * scale));
      // Detail follows the size of a part in the picture, not on the screen (large assemblies).
      this.detailScale = scale / was.ratio;
      // Edge lines as thin as on a sharp screen (at most twice their width on a plain one), whatever the width of the
      // picture: the edges of a large picture came out many pixels thick. (A line object sets its resolution from
      // the renderer as it is drawn, one pixel to a point here, so the width of the line is what changes.)
      const thick = Math.min(scale, 2);
      for (const m of lines) {
        widths.push(m.linewidth);
        m.linewidth *= thick;
      }
      const out = document.createElement("canvas");
      out.width = outW;
      out.height = outH;
      const octx = out.getContext("2d")!;
      if (background) {
        octx.fillStyle = background;
        octx.fillRect(0, 0, outW, outH);
      }
      this.renderer.setPixelRatio(1);
      this.hideFurniture(shadow);
      for (let ty = 0; ty < outH; ty += PICTURE_TILE) {
        for (let tx = 0; tx < outW; tx += PICTURE_TILE) {
          const tw = Math.min(PICTURE_TILE, outW - tx);
          const th = Math.min(PICTURE_TILE, outH - ty);
          // The whole view at the scale of the picture, of which this tile is one window.
          this.camera.setViewOffset(cssW * scale, cssH * scale, x0 * scale + tx, y0 * scale + ty, tw, th);
          this.renderer.setSize(tw, th, false);
          this.shadowStale = true;
          this.draw();
          octx.drawImage(this.renderer.domElement, 0, 0, tw, th, tx, ty, tw, th);
        }
      }
      return await new Promise((resolve) => out.toBlob((b) => resolve(b), "image/png"));
    } finally {
      restore();
    }
  }

  /**
   * The frames of a movie. The view is made ready as for a picture (no grid, planes, handle or hover; the ground
   * shadow as asked) and the camera takes the shape of the movie. Each `draw` draws what the camera sees into
   * `canvas`, `width` by `height` pixels on the `background` color (a movie has no transparency), in tiles as a picture is drawn.
   * `end` puts the view back as it was. Between frames the caller moves the camera (`aim`) or the section.
   * `frame`: points that stand for the model in the framing, in place of the parts (a movie of the modes of an
   * analysis frames the shapes of the modes over their swing).
   */
  beginMovie(width: number, height: number, shadow: boolean, background = "#ffffff", frame?: V3[]): MovieFrames {
    const cssH = Math.max(1, this.dom.clientHeight);
    const was = { ratio: this.renderer.getPixelRatio(), furniture: this.furniture.visible, planes: this.planeGroup.visible, handle: this.gizmoHelper?.visible ?? false, ground: this.ground.visible, view: this.getView() };
    const hover = this.hover;
    this.capturing = true;
    this.tween = null;
    this.movingUntil = 0; // full detail: the view does not count as moving while a movie is made
    this.hideFurniture(shadow);
    this.hover = null;
    this.applyHighlights();
    // The camera at the shape of the movie: the same height of view as the window, wider or narrower.
    const halfH = 100;
    this.camera.left = (-halfH * width) / height;
    this.camera.right = (halfH * width) / height;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();
    // Detail and edge lines for the size of the movie, as for a picture.
    const scale = height / cssH;
    this.detailScale = scale / was.ratio;
    const found = new Set<{ resolution: THREE.Vector2; linewidth: number }>(this.lineMaterials);
    this.scene.traverse((o) => void ((o as LineSegments2).isLineSegments2 && found.add((o as LineSegments2).material)));
    const lines = [...found];
    const widths = lines.map((m) => m.linewidth);
    for (const m of lines) m.linewidth *= Math.min(scale, 2);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    // The model, for the framing of the movie: the box, without stray pieces far out from the rest, and points on the
    // outside of the parts within the box.
    const { box, outline: points } = frame?.length
      ? { box: new THREE.Box3().setFromPoints(frame.map((q) => new THREE.Vector3(q[0], q[1], q[2]))), outline: frame.map((q) => new THREE.Vector3(q[0], q[1], q[2])) }
      : this.framing();
    this.movieBounds = this.boundsPoints();
    const center = box.getCenter(new THREE.Vector3());
    let firstFrame = true;
    return {
      canvas,
      center: center.toArray() as V3,
      range: (axis) => {
        const i = "xyz".indexOf(axis);
        return [box.min.getComponent(i), box.max.getComponent(i)];
      },
      draw: () => {
        this.applyDetail();
        this.hideFurniture(shadow);
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, width, height);
        this.renderer.setPixelRatio(1);
        for (let ty = 0; ty < height; ty += PICTURE_TILE) {
          for (let tx = 0; tx < width; tx += PICTURE_TILE) {
            const tw = Math.min(PICTURE_TILE, width - tx);
            const th = Math.min(PICTURE_TILE, height - ty);
            this.camera.setViewOffset(width, height, tx, ty, tw, th);
            this.renderer.setSize(tw, th, false);
            // The shadow is fitted to the model once: the model does not move while the camera turns.
            if (firstFrame) this.shadowStale = true;
            this.draw();
            ctx.drawImage(this.renderer.domElement, 0, 0, tw, th, tx, ty, tw, th);
          }
        }
        firstFrame = false;
        this.camera.clearViewOffset();
        // The frame is drawn: the loop of the window has nothing to draw (a move of the section asks for a render).
        this.dirty = false;
      },
      aim: (dir: V3, target: V3, zoom: number) => {
        this.controls.target.set(target[0], target[1], target[2]);
        const d = new THREE.Vector3(dir[0], dir[1], dir[2]).normalize();
        this.camera.position.copy(this.controls.target).addScaledVector(d, 1000);
        this.camera.zoom = zoom;
        this.camera.lookAt(this.controls.target);
        this.camera.updateProjectionMatrix();
        this.camera.updateMatrixWorld();
      },
      zoomToFit: (dir: V3, about?: V3) => {
        // The zoom at which the model fills the movie with a small margin, in the axes of the camera as `aim` sets them
        // (three.js lookAt: x across the up direction, y up the frame).
        const mid = about ? new THREE.Vector3(about[0], about[1], about[2]) : center;
        const margin = 1.08;
        const z = new THREE.Vector3(dir[0], dir[1], dir[2]).normalize();
        const x = new THREE.Vector3().crossVectors(this.camera.up, z);
        if (x.lengthSq() < 1e-12) x.crossVectors(Math.abs(z.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0), z);
        x.normalize();
        const y = new THREE.Vector3().crossVectors(z, x);
        let mx = 1e-6;
        let my = 1e-6;
        for (const q of points) {
          const d = q.clone().sub(mid);
          mx = Math.max(mx, Math.abs(d.dot(x)));
          my = Math.max(my, Math.abs(d.dot(y)));
        }
        return Math.min((halfH * width) / height / (mx * margin), halfH / (my * margin));
      },
      end: () => {
        this.capturing = false;
        this.movieBounds = null;
        this.camera.clearViewOffset();
        this.detailScale = 1;
        lines.forEach((m, k) => (m.linewidth = widths[k]));
        this.renderer.setPixelRatio(was.ratio);
        this.furniture.visible = was.furniture;
        this.planeGroup.visible = was.planes;
        if (this.gizmoHelper) this.gizmoHelper.visible = was.handle;
        this.ground.visible = was.ground;
        this.hover = hover;
        this.resize(); // the camera at the shape of the window again
        this.setView(was.view, false);
        this.applyHighlights();
        this.shadowStale = true;
        this.needsRender = true;
      },
    };
  }

  /** The widest picture, in pixels (where the part fills the whole picture): the largest side of a browser image. */
  get largestPicture(): number {
    return this.blind ? 0 : PICTURE_SIDE;
  }

  /** True while a camera transition is running. */
  get animating(): boolean {
    return this.tween !== null;
  }

  requestRender(): void {
    this.needsRender = true;
  }

  private frame(): void {
    if (this.tween) {
      const tw = this.tween;
      let u = (performance.now() - tw.t0) / tw.dur;
      if (u >= 1) u = 1;
      const s = u * u * (3 - 2 * u);
      // Spherical interpolation of the view direction.
      const qa = new THREE.Quaternion().setFromUnitVectors(tw.from, tw.to);
      const q = new THREE.Quaternion().slerp(qa, s);
      const dir = tw.from.clone().applyQuaternion(q);
      const target = tw.target0.clone().lerp(tw.target1, s);
      this.controls.target.copy(target);
      this.camera.position.copy(target).addScaledVector(dir, 1000);
      this.camera.zoom = Math.exp(Math.log(tw.zoom0) + (Math.log(tw.zoom1) - Math.log(tw.zoom0)) * s);
      this.camera.updateProjectionMatrix();
      this.controls.update();
      if (u >= 1) this.tween = null;
      this.dirty = true;
      this.onCameraChange?.();
    }
    if (this.dirty) {
      this.dirty = false;
      this.draw();
    }
  }

  // ---------- print preview ----------

  /**
   * Show how the part would print, or pass null to end the preview. Surfaces that face the bed and lean less than
   * `angle` degrees from the horizontal are tinted (they need support), as are the faces listed as thin. The bed is
   * drawn as a rectangle under the part: `bed` gives its corner, the directions of its sides and their lengths.
   */
  setPrintPreview(p: { down: V3; angle: number; thinFaces: number[]; bed: { o: V3; x: V3; y: V3; z: V3; size: [number, number] } } | null): void {
    const before = this.printView ? this.printView.down.clone() : null;
    this.printGroup.clear();
    this.printView = p ? { down: new THREE.Vector3(...p.down).normalize(), limit: Math.cos((p.angle * Math.PI) / 180), thin: new Set(p.thinFaces) } : null;
    if (p) {
      // The part is drawn as the part will lie on the bed: the bed is the floor of the view, with one corner at the origin.
      const { o, x, y, z, size } = p.bed;
      const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      this.partGroup.matrixAutoUpdate = false;
      this.partGroup.matrix.set(x[0], x[1], x[2], -dot(o, x), y[0], y[1], y[2], -dot(o, y), z[0], z[1], z[2], -dot(o, z), 0, 0, 0, 1);
      this.partGroup.matrixWorldNeedsUpdate = true;
      const drop = -0.03; // a hair below the part, so that the two do not flicker
      const pts = [0, 0, drop, size[0], 0, drop, size[0], size[1], drop, 0, size[1], drop];
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      const plate = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0x5b6b7f, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }));
      plate.renderOrder = -1;
      const edge = new THREE.LineLoop(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial({ color: 0x3b4756, transparent: true, opacity: 0.8 }));
      // Lines every 20 mm give the bed a scale.
      const lines: number[] = [];
      for (let u = 20; u < size[0] - 1e-6; u += 20) lines.push(u, 0, drop, u, size[1], drop);
      for (let v = 20; v < size[1] - 1e-6; v += 20) lines.push(0, v, drop, size[0], v, drop);
      const grid = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(lines, 3)), new THREE.LineBasicMaterial({ color: 0x3b4756, transparent: true, opacity: 0.22, depthWrite: false }));
      grid.renderOrder = -1;
      this.printGroup.add(plate, grid, edge);
    } else {
      this.partGroup.matrix.identity();
      this.partGroup.matrixAutoUpdate = true;
      this.partGroup.matrixWorldNeedsUpdate = true;
    }
    this.applyLighting();
    this.applyHighlights();
    this.needsRender = true;
    // A new way of lying on the bed (or the end of the preview) is brought into view.
    const now = this.printView?.down ?? null;
    if (!!before !== !!now || (before && now && before.dot(now) < 0.999)) this.fit(false);
  }

  get printPreview(): boolean {
    return !!this.printView;
  }

  // ---------- quick render ----------

  /** Switch the quick render on or off: no edge lines, grid or axes; each part in the look of its material; a soft shadow under the model. */
  setQuickRender(on: boolean): void {
    if (on === this.quick) return;
    this.quick = on;
    this.setResult(this.lastResult, { ghost: this.ghost });
    if (this.asmGroup.visible) this.setAssembly(this.lastPlaced);
    this.applyHighlights();
    this.needsRender = true;
  }

  /** Show or leave out the shadow on the ground in the Render view. Pictures follow the view. */
  setGroundShadow(on: boolean): void {
    if (on === this.groundShadow) return;
    this.groundShadow = on;
    this.applyLighting();
    this.needsRender = true;
  }

  get groundShadowOn(): boolean {
    return this.groundShadow;
  }

  get quickRender(): boolean {
    return this.quick;
  }

  /** The look of the single part in the quick render (from its material), or null for a part with no material. */
  setPartLook(look: Look | null): void {
    const same = JSON.stringify(look) === JSON.stringify(this.partLook);
    this.partLook = look;
    if (!same && this.quick) this.setResult(this.lastResult, { ghost: this.ghost });
  }

  /** Lights for the view in force: the working light, or the studio light of the quick render. */
  private applyLighting(): void {
    const showy = this.quick && !(this.ghost && !this.asmGroup.visible);
    this.furniture.visible = !showy && !this.printView;
    this.keyLight.visible = showy;
    if (!showy) this.glassLight.visible = false;
    this.ground.visible = showy && this.groundShadow;
    const rig = RIGS[this.lightPreset];
    // The lamps beside the eye dim to a fill, so that the lamp fixed in the scene shapes the part and the shadow reads.
    this.lamps.forEach((l, k) => (l.intensity = LAMPS[k] * (showy ? rig.fill : 1)));
    const tint = kelvinTint(this.lightK);
    this.lamps.forEach((l) => l.color.set(0xffffff).multiply(showy ? tint : WHITE));
    this.hemi.color.set(showy ? rig.sky[0] : 0xffffff).multiply(showy ? tint : WHITE);
    this.hemi.groundColor.set(showy ? rig.sky[1] : 0xb4bcc7).multiply(showy ? tint : WHITE);
    this.hemi.intensity = showy ? rig.sky[2] : SKY;
    this.keyLight.color.set(rig.key.color).multiply(tint);
    this.keyLight.intensity = rig.key.intensity;
    this.keyLight.shadow.radius = this.glassLight.shadow.radius = rig.key.blur;
    (this.ground.material as THREE.ShadowMaterial).opacity = rig.shadow;
    this.scene.environmentIntensity = showy ? 1 : STUDIO;
    if (this.roomEnv) this.scene.environment = showy ? this.rigEnv(this.lightPreset) : this.roomEnv;
    this.scene.environmentRotation.set(0, 0, showy ? (this.lightTurn * Math.PI) / 180 : 0);
    this.renderer.toneMapping = showy ? THREE.NeutralToneMapping : THREE.NoToneMapping;
    this.renderer.toneMappingExposure = showy ? rig.exposure * Math.pow(2, this.lightEV) : 1;
  }

  /** The room of a lighting at the color temperature in force as an environment map. The last few are kept. */
  private rigEnv(preset: LightPreset): THREE.Texture {
    const key = `${preset}:${this.lightK}`;
    let t = this.rigEnvs.get(key);
    if (t) {
      this.rigEnvs.delete(key); // most recent last
    } else {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      t = pmrem.fromScene(rigScene(RIGS[preset], kelvinTint(this.lightK)), 0.02).texture;
      pmrem.dispose();
      for (const [k, old] of this.rigEnvs) {
        if (this.rigEnvs.size < 6) break;
        if (old !== this.scene.environment) { old.dispose(); this.rigEnvs.delete(k); }
      }
    }
    this.rigEnvs.set(key, t);
    return t;
  }

  /** Choose the lighting of the Render view, its turn about the vertical in degrees, its color temperature in kelvin and
   *  its exposure in stops (-2 to 2; each stop doubles or halves the light). */
  setLighting(preset: LightPreset, turn = this.lightTurn, kelvin = this.lightK, ev = this.lightEV): void {
    if (!RIGS[preset]) preset = "studio";
    turn = ((((turn + 180) % 360) + 360) % 360) - 180;
    kelvin = Number.isFinite(kelvin) ? Math.round(Math.min(MAX_K, Math.max(MIN_K, kelvin)) / 100) * 100 : NEUTRAL_K;
    ev = Number.isFinite(ev) ? Math.round(Math.min(2, Math.max(-2, ev)) * 10) / 10 : 0;
    if (preset === this.lightPreset && turn === this.lightTurn && kelvin === this.lightK && ev === this.lightEV) return;
    this.lightPreset = preset;
    this.lightTurn = turn;
    this.lightK = kelvin;
    this.lightEV = ev;
    this.applyLighting();
    this.shadowStale = true;
    this.needsRender = true;
  }

  get lighting(): { preset: LightPreset; turn: number; kelvin: number; ev: number } {
    return { preset: this.lightPreset, turn: this.lightTurn, kelvin: this.lightK, ev: this.lightEV };
  }

  /** Aim the shadow lamp at the model and lay the floor under the lowest point. */
  private fitShadow(): void {
    const box = new THREE.Box3().setFromPoints(this.boundsPoints().points);
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(1, box.getSize(new THREE.Vector3()).length() / 2);
    this.keyLight.target.position.copy(c);
    this.keyLight.position.copy(c).addScaledVector(keyFrom(RIGS[this.lightPreset], this.lightTurn), 3 * r);
    const cam = this.keyLight.shadow.camera;
    // The floor shadow reaches past the model on the side away from the lamp, so the shadow frame is wider than the model.
    cam.left = cam.bottom = -2.4 * r;
    cam.right = cam.top = 2.4 * r;
    cam.near = 0.5 * r;
    cam.far = 6 * r;
    cam.updateProjectionMatrix();
    const texel = (4.8 * r) / this.keyLight.shadow.mapSize.x;
    this.keyLight.shadow.normalBias = 2 * texel;
    this.keyLight.shadow.bias = -0.0004;
    const g = this.glassLight;
    g.position.copy(this.keyLight.position);
    g.target.position.copy(c);
    g.shadow.camera.copy(cam);
    g.shadow.camera.layers.set(0);
    g.shadow.normalBias = this.keyLight.shadow.normalBias;
    g.shadow.bias = this.keyLight.shadow.bias;
    this.ground.scale.set(12 * r, 12 * r, 1);
    this.ground.position.set(c.x, c.y, box.min.z - 0.002 * r);
  }

  /**
   * Put each opaque mesh that casts a shadow on the layer OPAQUE, which the key light sees, and keep see-through
   * meshes (glass) off that layer. Returns true if a see-through mesh casts a shadow.
   */
  private sortCasters(): boolean {
    const clear = (o: THREE.Object3D): boolean => {
      const m = o as THREE.Mesh;
      const mat = Array.isArray(m.material) ? m.material[0] : m.material;
      return !!mat?.transparent || ((mat as THREE.MeshPhysicalMaterial)?.transmission ?? 0) > 0;
    };
    this.scene.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh || !o.castShadow) return;
      if (clear(o)) o.layers.disable(OPAQUE);
      else o.layers.enable(OPAQUE);
    });
    let glass = false;
    this.scene.traverseVisible((o) => {
      if (!glass && (o as THREE.Mesh).isMesh && o.castShadow && clear(o)) glass = true;
    });
    return glass;
  }

  /** Draw one frame. */
  private draw(): void {
    this.fitDepth();
    this.applyDetail();
    if (this.keyLight.visible && this.shadowStale) {
      this.fitShadow();
      // The second shadow map is made only while some glass casts a shadow.
      this.glassLight.visible = this.sortCasters();
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.shadowStale = false;
    this.renderer.render(this.scene, this.camera);
  }

  /** The sphere around a box of the model and the floor grid (the grid lies about the origin, in z = 0). */
  private setDepthSphere(box: THREE.Box3): void {
    box.getBoundingSphere(this.depthSphere);
    this.depthSphere.union(new THREE.Sphere(new THREE.Vector3(), this.gridExtent * Math.SQRT2));
  }

  /**
   * The depth range of the view: 5 m either side of the camera, or more where the model or the grid reaches farther.
   * The camera stands 1 m in front of the point the view turns about, so with a range fixed at 5 m, the parts of a model
   * a few meters across more than 4 m behind that point were not drawn.
   */
  private fitDepth(): void {
    const s = this.depthSphere;
    const ahead = this.camera.getWorldDirection(this.depthAhead);
    const d = this.depthTo.subVectors(s.center, this.camera.position).dot(ahead);
    const reach = s.radius * 1.05 + 10;
    const near = Math.min(-5000, d - reach);
    const far = Math.max(5000, d + reach);
    if (near === this.camera.near && far === this.camera.far) return;
    this.camera.near = near;
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
  }
  private depthAhead = new THREE.Vector3();
  private depthTo = new THREE.Vector3();
  private movedSphere = new THREE.Sphere();

  // ---------- assembly display ----------

  /**
   * Detail by size on screen, for the copies in batches: each copy of a part is drawn in full, as its bounding box,
   * or not at all, by the size of the part in pixels. The view is orthographic, so all copies of one part have the
   * same size on screen and one test settles the whole batch. The section view keeps full detail (the cut faces).
   */
  private applyDetail(): void {
    // While the view moves, each part counts as four times smaller, and parts placed once have no edge lines.
    const moving = performance.now() < this.movingUntil;
    const pxPerUnit = (((this.dom.clientHeight * this.camera.zoom) / Math.max(1e-9, this.camera.top - this.camera.bottom)) * this.detailScale) / (moving ? 4 : 1);
    for (const grp of [this.asmGroup, this.contextGroup]) {
      if (!grp.visible) continue;
      for (const o of grp.children) {
        const b = o.userData.batch as Batch | undefined;
        if (!b || o !== b.mesh) continue;
        const px = 2 * b.radius * pxPerUnit;
        // While the view moves, a batch of many triangles in all (hundreds of copies of a detailed part) is drawn as boxes.
        const heavy = moving && b.mesh.count * ((b.mesh.geometry.index?.count ?? 0) / 3) > MOVING_BATCH_TRIANGLES;
        const coarse = (b.mesh.geometry as TreeGeometry).coarse;
        // In the section view, a batch with copies across the plane is drawn in full, with the cut faces; the other
        // batches are drawn as in the whole view.
        const cut = this.section ? this.cutCopies(b) : 0;
        b.tier = cut ? "full" : heavy ? (px >= SEEN_PX ? "box" : "none") : tierOf(px, !!coarse);
        // A batch in groups draws the groups (a batch cut by the section draws the whole batch, with its stencils).
        const grouped = b.groups.length > 0 && !cut;
        const drawn = b.tier === "full" || b.tier === "mid";
        b.mesh.visible = b.tier === "full" && !grouped;
        for (const st of b.stencils) st.visible = cut > 0 && b.mesh.visible;
        if (b.cap) b.cap.visible = cut > 0 && b.mesh.visible;
        if (b.tier === "mid" && !grouped && !b.mid) grp.add((b.mid = sameCopies(b.mesh, coarse!)));
        if (b.mid) b.mid.visible = b.tier === "mid" && !grouped;
        // Edge lines on copies large enough on screen (or cut by the section), and not while the view moves.
        const lines = drawn && !moving && (px >= LINES_PX || cut > 0);
        if (b.edges) b.edges.visible = lines && !grouped;
        for (const g of b.groups) {
          if (grouped && drawn && g.stale) {
            g.mesh.computeBoundingSphere();
            if (g.edges) g.edges.geometry.boundingSphere = g.mesh.boundingSphere;
            g.stale = false;
          }
          g.mesh.visible = grouped && b.tier === "full";
          if (grouped && b.tier === "mid" && !g.mid) grp.add((g.mid = sameCopies(g.mesh, coarse!)));
          if (g.mid) g.mid.visible = grouped && b.tier === "mid";
          if (g.edges) g.edges.visible = grouped && lines;
        }
        b.box.visible = b.tier === "box";
      }
    }
    // Parts placed once, in a large assembly (only those have a box).
    if (!this.asmGroup.visible) return;
    for (const o of this.placed.values()) {
      if (o.batch || !o.box) continue;
      const px = 2 * o.mesh.geometry.boundingSphere!.radius * pxPerUnit;
      const coarse = (o.mesh.geometry as TreeGeometry).coarse;
      const cut = !!this.section && this.crossesCut(o);
      const tier: Tier = cut ? "full" : tierOf(px, !!coarse);
      if (tier === "mid" && !o.mid) {
        o.mid = new THREE.Mesh(coarse!, o.mesh.material);
        o.mid.castShadow = o.mesh.castShadow;
        o.mid.receiveShadow = o.mesh.receiveShadow;
        o.mid.userData.placedId = o.mesh.userData.placedId; // picked as drawn
        if (o.mesh.userData.faint) o.mid.userData.faint = true;
        o.mid.raycast = treeRaycast;
        o.group.add(o.mid);
      }
      o.mesh.visible = tier === "full";
      if (o.mid) o.mid.visible = tier === "mid";
      o.box.visible = tier === "box";
      for (const st of o.stencils ?? []) st.visible = cut;
      if (o.cap) o.cap.visible = cut;
      if (o.lines) o.lines.visible = !moving && (tier === "full" || tier === "mid") && (px >= LINES_PX || cut);
    }
    if (this.section) this.orderCuts();
  }

  /**
   * The order of the section passes, part by part: the stencil passes of a part, then the cut face of the part, which
   * sets the count back to zero for the next part. Each cut face then takes the color of its own part. Parts placed
   * once in a small assembly are found here to cross the plane or not (a large assembly finds them in applyDetail).
   */
  private orderCuts(): void {
    const cuts: { stencils: THREE.Mesh[]; cap: THREE.Mesh }[] = [];
    for (const o of this.asmGroup.children) {
      const b = o.userData.batch as Batch | undefined;
      if (b && o === b.mesh && b.cap?.visible) cuts.push({ stencils: b.stencils, cap: b.cap });
    }
    for (const o of this.placed.values()) {
      if (o.batch || !o.cap || !o.stencils) continue;
      if (!o.box) {
        const crossing = this.crossesCut(o);
        for (const st of o.stencils) st.visible = crossing;
        o.cap.visible = crossing;
      }
      if (o.cap.visible) cuts.push({ stencils: o.stencils, cap: o.cap });
    }
    // Orders between 1 and 2: after the parts (0) and before what is drawn over them.
    const step = 1 / (2 * cuts.length + 2);
    cuts.forEach((c, k) => {
      for (const st of c.stencils) st.renderOrder = 1 + (2 * k + 1) * step;
      c.cap.renderOrder = 1 + (2 * k + 2) * step;
    });
  }

  /**
   * The copies of a batch that cross the plane of the section, put in the instance matrices of the stencil passes, and
   * their number. Only those copies need the stencil passes: a copy wholly on the kept side adds as many front faces
   * as back faces to the count, and a copy wholly on the other side is cut away. A copy crosses when the sphere around
   * it meets the plane.
   */
  private cutCopies(b: Batch): number {
    const p = this.clipPlane;
    const colors = b.mesh.instanceColor;
    const at = [p.normal.x, p.normal.y, p.normal.z, p.constant, b.mesh.instanceMatrix.version, colors?.version ?? 0];
    if (b.cutAt && at.every((v, i) => v === b.cutAt![i])) return b.cutAt[at.length];
    const c = b.centers;
    const r = b.radius;
    const { x: nx, y: ny, z: nz } = p.normal;
    const from = b.mesh.instanceMatrix.array as Float32Array;
    const to = b.stencils.length ? (b.stencils[0].instanceMatrix.array as Float32Array) : null;
    // The cut face of each copy across the plane: a square on the plane over the copy, in the color of the copy.
    const cap = b.cap;
    const squares = cap ? (cap.instanceMatrix.array as Float32Array) : null;
    const tints = cap?.instanceColor ? (cap.instanceColor.array as Float32Array) : null;
    const tint = colors ? (colors.array as Float32Array) : null;
    let n = 0;
    for (let k = 0, all = b.ids.length; k < all; k++) {
      if (Math.abs(nx * c[3 * k] + ny * c[3 * k + 1] + nz * c[3 * k + 2] + p.constant) > r) continue;
      to?.set(from.subarray(16 * k, 16 * k + 16), 16 * n);
      if (squares) this.capMatrix(this.capCenter.set(c[3 * k], c[3 * k + 1], c[3 * k + 2]), r, this.capPlace).toArray(squares, 16 * n);
      if (tints && tint) tints.set(tint.subarray(3 * k, 3 * k + 3), 3 * n);
      n++;
    }
    for (const st of b.stencils) st.count = n;
    if (b.stencils.length) b.stencils[0].instanceMatrix.needsUpdate = true;
    if (cap) {
      cap.count = n;
      cap.instanceMatrix.needsUpdate = true;
      if (cap.instanceColor) cap.instanceColor.needsUpdate = true;
    }
    b.cutAt = [...at, n];
    return n;
  }

  /** True when the sphere around a part placed once meets the plane of the section. */
  private crossesCut(o: PlacedObject): boolean {
    const s = o.mesh.geometry.boundingSphere!;
    const c = s.center.clone().applyQuaternion(o.group.quaternion).add(o.group.position);
    return Math.abs(this.clipPlane.distanceToPoint(c)) <= s.radius;
  }

  /** How much larger than on the screen the parts are drawn now: above 1 while a large picture is made. */
  private detailScale = 1;
  private treeTimer = 0;
  /** Until when the view counts as moving (an orbit, a pan or a zoom), and the timer that draws the view again at rest. */
  private movingUntil = 0;
  private restTimer = 0;

  /** Makes the search trees for picking between frames, smallest meshes first, about 12 ms of work at a time. */
  private growTrees(): void {
    clearTimeout(this.treeTimer);
    // A large assembly gets simplified meshes too, for parts of a middle size on screen (applyDetail).
    const large = [...this.placed.values()].some((o) => o.batch || o.box);
    const todo = [...this.placedGeoms.values()].map((g) => g.geom as TreeGeometry).filter((g) => g.index && (!g.boundsTree || (large && g.coarse === undefined)));
    todo.sort((a, b) => a.index!.count - b.index!.count);
    const step = (): void => {
      const until = performance.now() + 12;
      while (todo.length && performance.now() < until) {
        const g = todo.shift()!;
        growTree(g);
        if (large) coarsen(g);
      }
      if (todo.length) this.treeTimer = window.setTimeout(step, 16);
      this.needsRender = true;
    };
    if (todo.length) void MeshoptSimplifier.ready.then(() => (this.treeTimer = window.setTimeout(step, 200)));
  }

  /**
   * Splits the copies of a heavy batch into groups by place, in Morton order of their centers: each group is drawn
   * as an instanced mesh of its own with a bounding sphere of its own, so that a group out of view is not drawn.
   */
  private groupByPlace(b: Batch, parent: THREE.Group): void {
    const n = b.ids.length;
    const c = b.centers;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < n; k++) for (let a = 0; a < 3; a++) (lo[a] = Math.min(lo[a], c[3 * k + a])), (hi[a] = Math.max(hi[a], c[3 * k + a]));
    const spread = (v: number): number => {
      let x = v & 0x3ff;
      x = (x | (x << 16)) & 0x30000ff;
      x = (x | (x << 8)) & 0x300f00f;
      x = (x | (x << 4)) & 0x30c30c3;
      return (x | (x << 2)) & 0x9249249;
    };
    const cell = (k: number, a: number): number => Math.floor((1023 * (c[3 * k + a] - lo[a])) / Math.max(1e-9, hi[a] - lo[a]));
    const order = Array.from({ length: n }, (_, k) => k).map((k) => ({ k, code: spread(cell(k, 0)) | (spread(cell(k, 1)) << 1) | (spread(cell(k, 2)) << 2) }));
    order.sort((p, q) => p.code - q.code);
    const per = Math.ceil(n / Math.min(MOST_GROUPS, Math.ceil(n / 4)));
    b.where = new Int32Array(2 * n);
    const m = new THREE.Matrix4();
    const color = new THREE.Color();
    for (let start = 0, g = 0; start < n; start += per, g++) {
      const ks = order.slice(start, start + per).map((e) => e.k);
      const gm = new THREE.InstancedMesh(b.mesh.geometry, b.mesh.material, ks.length);
      ks.forEach((k, j) => {
        b.mesh.getMatrixAt(k, m);
        gm.setMatrixAt(j, m);
        b.mesh.getColorAt(k, color);
        gm.setColorAt(j, color);
        b.where[2 * k] = g;
        b.where[2 * k + 1] = j;
      });
      gm.castShadow = b.mesh.castShadow;
      gm.receiveShadow = b.mesh.receiveShadow;
      gm.raycast = () => {}; // picking goes to the batch itself
      gm.computeBoundingSphere();
      gm.visible = false;
      parent.add(gm);
      const edges = b.thin ? this.batchEdges(b.thin, gm, (b.mesh.material as THREE.Material).clippingPlanes?.length ? true : false, false) : null;
      if (edges) parent.add(edges);
      b.groups.push({ mesh: gm, stale: false, edges });
    }
  }

  /**
   * The edge lines of the copies of a part in one draw: thin lines on the instance matrices of `on`. Line objects
   * have no instancing of their own in three.js; the instancing code of the shaders is switched on by name, and
   * the matrices are bound as an attribute of the geometry.
   */
  private batchEdges(thin: Float32Array, on: THREE.InstancedMesh, cut: boolean, ghost: boolean): THREE.LineSegments {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(thin, 3));
    g.setAttribute("instanceMatrix", on.instanceMatrix);
    g.instanceCount = on.count;
    g.boundingSphere = on.boundingSphere; // the sphere around all the copies, for culling
    const mat = new THREE.LineBasicMaterial({ color: COLORS.edge, transparent: ghost, opacity: ghost ? 0.3 : 1 });
    mat.defines = { USE_INSTANCING: "" };
    if (cut) mat.clippingPlanes = [this.clipPlane];
    const lines = new THREE.LineSegments(g, mat);
    lines.raycast = () => {};
    lines.visible = false;
    return lines;
  }

  /** The center of the bounding sphere of one copy in a batch, kept for a quick test of the ray when picking. */
  private setCenter(b: Batch, k: number, pos: V3, quat: [number, number, number, number]): void {
    const c = b.mesh.geometry.boundingSphere!.center.clone().applyQuaternion(new THREE.Quaternion(quat[0], quat[1], quat[2], quat[3]));
    b.centers[3 * k] = c.x + pos[0];
    b.centers[3 * k + 1] = c.y + pos[1];
    b.centers[3 * k + 2] = c.z + pos[2];
  }

  /**
   * The ray against a batch: a quick test of the bounding sphere of every copy, then the triangles of the copies
   * that the ray meets, nearest first, until no nearer hit is possible. (Testing the triangles of half a million
   * copies took a third of a second for each move of the cursor.)
   */
  private raycastBatch(b: Batch, drawn: THREE.InstancedMesh, raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
    const inv = b.mesh.matrixWorld.clone().invert();
    const ray = raycaster.ray.clone().applyMatrix4(inv);
    const { x: ox, y: oy, z: oz } = ray.origin;
    const { x: dx, y: dy, z: dz } = ray.direction;
    // The sphere around each copy holds the part, and the box of the part too.
    const bb = b.mesh.geometry.boundingBox!;
    const r = drawn === b.mesh ? b.radius : Math.max(b.radius, b.mesh.geometry.boundingSphere!.center.distanceTo(bb.max), b.mesh.geometry.boundingSphere!.center.distanceTo(bb.min));
    const r2 = r * r;
    const near: { k: number; t: number }[] = [];
    const c = b.centers;
    for (let k = 0, n = b.ids.length; k < n; k++) {
      const vx = c[3 * k] - ox, vy = c[3 * k + 1] - oy, vz = c[3 * k + 2] - oz;
      const t = vx * dx + vy * dy + vz * dz;
      if (t < -r) continue;
      if (vx * vx + vy * vy + vz * vz - t * t > r2) continue;
      near.push({ k, t: t - r });
    }
    if (!near.length) return;
    near.sort((p, q) => p.t - q.t);
    const one = new THREE.Mesh(drawn.geometry, b.mesh.material);
    if (drawn === b.mesh) one.raycast = treeRaycast;
    const m = new THREE.Matrix4();
    const found: THREE.Intersection[] = [];
    let best = Infinity;
    for (const { k, t } of near) {
      if (t > best) break; // no copy further on can be hit nearer
      b.mesh.getMatrixAt(k, m);
      one.matrixWorld.multiplyMatrices(b.mesh.matrixWorld, m);
      const got: THREE.Intersection[] = [];
      one.raycast(raycaster, got);
      for (const h of got) {
        h.instanceId = k;
        h.object = drawn;
        found.push(h);
        // A point that the section view has cut away hides nothing: the copies behind are still searched.
        if (!this.clipped(h.point)) best = Math.min(best, h.distance);
      }
    }
    hits.push(...found);
  }

  private placedGeometry(item: PlacedItem): { geom: THREE.BufferGeometry; lines: LineSegmentsGeometry | null; thin: Float32Array | null } {
    let g = this.placedGeoms.get(item.key);
    if (g) return g;
    const md = item.mesh;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(md.positions, 3));
    geom.setAttribute("normal", new THREE.BufferAttribute(md.normals, 3));
    geom.setIndex(new THREE.BufferAttribute(md.indices, 1));
    geom.computeBoundingBox();
    geom.computeBoundingSphere();
    const seam = new Set(item.edges.filter((e) => e.seam).map((e) => e.id));
    const pts: number[] = [];
    for (const eg of md.edgeGroups) {
      if (seam.has(eg.edgeId)) continue;
      for (let i = eg.start * 3; i < (eg.start + eg.count) * 3; i++) pts.push(md.lines[i]);
    }
    let lines: LineSegmentsGeometry | null = null;
    if (pts.length) {
      lines = new LineSegmentsGeometry();
      lines.setPositions(pts);
    }
    g = { geom, lines, thin: pts.length ? new Float32Array(pts) : null };
    this.placedGeoms.set(item.key, g);
    return g;
  }

  /** The material of a placed part, in the working view, the quick render, or faint (ghost). */
  private placedMaterial(item: PlacedItem, geom: THREE.BufferGeometry, ghost: boolean): { mat: THREE.MeshStandardMaterial; color: THREE.Color; showy: boolean; seeThrough: boolean; cut: boolean } {
    // In the quick render the color comes from the material alone: a part with no material is drawn plain, not in its palette color.
    const showy = this.quick && !ghost;
    const look = showy ? (item.look ?? PLAIN_LOOK) : null;
    const color = new THREE.Color(look ? look.color : item.color);
    const seeThrough = ghost || (look?.opacity ?? 1) < 1;
    const marked = !!look?.marks && !!item.faces;
    if (marked) addMarks(geom, item.mesh, item.faces!);
    const clear = !ghost && look && (look.opacity ?? 1) < 1;
    const mat = (clear ? glassMaterial(look, geom) : marked ? machinedMaterial : (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p))({
      color,
      metalness: look?.metalness ?? WORK_FINISH.metalness,
      roughness: look?.roughness ?? WORK_FINISH.roughness,
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: depthBias(item.key),
      side: THREE.DoubleSide,
      transparent: seeThrough,
      opacity: ghost ? 0.22 : (look?.opacity ?? 1),
      depthWrite: !ghost,
    });
    const cut = !ghost && !!this.section;
    if (cut) mat.clippingPlanes = [this.clipPlane];
    mat.clipShadows = true;
    return { mat, color, showy, seeThrough, cut };
  }

  /** The two stencil materials of the section view, which find where the cutting plane is inside a solid. */
  private stencilMaterials(): THREE.MeshBasicMaterial[] {
    return ([[THREE.BackSide, THREE.IncrementWrapStencilOp], [THREE.FrontSide, THREE.DecrementWrapStencilOp]] as const).map(([side, op]) => {
      const sm = new THREE.MeshBasicMaterial({ side, colorWrite: false, depthWrite: false, depthTest: false });
      sm.clippingPlanes = [this.clipPlane];
      sm.stencilWrite = true;
      sm.stencilFunc = THREE.AlwaysStencilFunc;
      sm.stencilFail = sm.stencilZFail = sm.stencilZPass = op;
      return sm;
    });
  }

  /** The copies and the boxes of a batch, freed on the graphics card (the part mesh is kept, see dropUnusedGeometry). */
  private dropBatch(b: Batch): void {
    b.box.geometry.dispose();
    (b.box.material as THREE.Material).dispose();
    for (const m of [b.mesh, b.box, ...b.stencils, ...(b.cap ? [b.cap] : []), ...b.groups.map((g) => g.mesh), ...[b.mid, ...b.groups.map((g) => g.mid)].filter((x): x is THREE.InstancedMesh => !!x)]) m.dispose();
    for (const e of [b.edges, ...b.groups.map((g) => g.edges)]) {
      if (!e) continue;
      e.geometry.dispose();
      (e.material as THREE.Material).dispose();
    }
  }

  /** The objects of a batch in the scene: the copies, their boxes, the section passes, the groups by place, the edge lines. */
  private batchObjects(b: Batch): THREE.Object3D[] {
    return [b.mesh, b.box, ...b.stencils, b.cap, b.mid, b.edges, ...b.groups.flatMap((g) => [g.mesh, g.mid, g.edges])].filter((x): x is THREE.InstancedMesh | THREE.LineSegments => !!x);
  }

  /** In a large assembly, the copies of each part placed more than once, by part. A faint part is drawn alone, as a ghost. */
  private batchesOf(items: PlacedItem[]): Map<string, PlacedItem[]> {
    const copies = new Map<string, PlacedItem[]>();
    for (const item of items) {
      if (item.faint) continue;
      const list = copies.get(item.key);
      if (list) list.push(item);
      else copies.set(item.key, [item]);
    }
    for (const [key, list] of copies) if (list.length < 2) copies.delete(key);
    return copies;
  }

  private fillPlaced(group: THREE.Group, items: PlacedItem[], ghost: boolean, into?: Map<string, ShownObject>): void {
    // The batches of the last fill: their copies and their boxes are freed on the graphics card (the part meshes are kept, see dropUnusedGeometry).
    for (const o of group.children) {
      for (const c of o.children) if (c instanceof THREE.Mesh && c.geometry instanceof THREE.BoxGeometry) c.geometry.dispose(); // the boxes of parts placed once
      const b = o.userData.batch as Batch | undefined;
      if (b && o === b.mesh) this.dropBatch(b);
    }
    group.clear();
    // A large assembly: the copies of each part placed more than once go into one batch.
    const large = items.length >= batchFrom();
    const copies = large ? this.batchesOf(items) : new Map<string, PlacedItem[]>();
    for (const [, list] of copies) this.addBatch(group, list, ghost, into);
    for (const item of items) if (!copies.has(item.key) || item.faint) this.addPlaced(group, item, ghost, large, into);
  }

  /**
   * Draw some placed parts faint, or at full strength again, without making the whole scene again: only the objects
   * of the parts that change are made again, each part placed once and each batch of copies as the full fill makes
   * them. Each part stays where the view shows the part now.
   */
  setPlacedFaint(faint: Map<string, boolean>): void {
    const items = this.lastPlaced;
    if (!items || !this.asmGroup.visible) return;
    if (this.placedIndex?.items !== items) {
      const at = new Map<string, number>();
      const byKey = new Map<string, number[]>();
      items.forEach((item, k) => {
        at.set(item.id, k);
        const list = byKey.get(item.key);
        if (list) list.push(k);
        else byKey.set(item.key, [k]);
      });
      this.placedIndex = { items, at, byKey };
    }
    const { at, byKey } = this.placedIndex;
    const keys = new Set<string>();
    for (const [id, f] of faint) {
      const k = at.get(id);
      if (k !== undefined && !!items[k].faint !== f) keys.add(items[k].key);
    }
    if (!keys.size) return;
    const target = this.gizmoTarget;
    this.gizmo?.detach();
    this.setPlacedFaces([]);
    const group = this.asmGroup;
    const large = items.length >= batchFrom();
    for (const key of keys) {
      const batches = new Set<Batch>();
      const list: PlacedItem[] = [];
      for (const k of byKey.get(key)!) {
        const item = items[k];
        const o = this.placed.get(item.id);
        const f = faint.get(item.id) ?? !!item.faint;
        const pos: V3 = !o ? item.pos : o.batch ? [...o.pos] : [o.group.position.x, o.group.position.y, o.group.position.z];
        const quat: [number, number, number, number] = !o ? item.quat : o.batch ? [...o.quat] : [o.group.quaternion.x, o.group.quaternion.y, o.group.quaternion.z, o.group.quaternion.w];
        const { faint: _, ...rest } = item;
        items[k] = { ...rest, pos, quat, ...(f ? { faint: true } : {}) };
        list.push(items[k]);
        if (o?.batch) batches.add(o.batch);
        else if (o) {
          group.remove(o.group);
          o.box?.geometry.dispose();
          (o.mesh.material as THREE.Material).dispose();
          o.lines?.material.dispose();
        }
        this.placed.delete(item.id);
      }
      for (const b of batches) {
        group.remove(...this.batchObjects(b));
        this.dropBatch(b);
      }
      const copies = large ? this.batchesOf(list) : new Map<string, PlacedItem[]>();
      for (const [, l] of copies) this.addBatch(group, l, false, this.placed);
      for (const item of list) if (!copies.has(item.key) || item.faint) this.addPlaced(group, item, false, large, this.placed);
    }
    if (this.asmHover && !this.placed.has(this.asmHover)) this.asmHover = null;
    this.tinted = new Set([...this.tinted].filter((id) => this.placed.get(id)?.batch));
    this.paintPlaced();
    if (target && this.placed.has(target) && this.gizmo) this.gizmo.attach(this.handleObject(target)!);
    this.needsRender = true;
  }

  /** The copies of one part as one batch, drawn as instances of one mesh. */
  private addBatch(group: THREE.Group, list: PlacedItem[], ghost: boolean, into?: Map<string, ShownObject>): void {
    const { geom } = this.placedGeometry(list[0]);
    const { mat, showy, cut } = this.placedMaterial(list[0], geom, ghost);
    mat.color.set(0xffffff); // each copy has a color of its own
    const mesh = new THREE.InstancedMesh(geom, mat, list.length);
    const batch: Batch = { mesh, stencils: [], ids: list.map((i) => i.id), box: null!, radius: 0, centers: new Float32Array(0), groups: [], where: new Int32Array(0), tier: "full", edges: null, thin: showy ? null : this.placedGeometry(list[0]).thin };
    list.forEach((item, k) => {
      mesh.setMatrixAt(k, matrixOf(item.pos, item.quat));
      const color = new THREE.Color(showy ? (item.look ?? PLAIN_LOOK).color : item.color);
      mesh.setColorAt(k, color);
      into?.set(item.id, { batch, index: k, color, pos: [...item.pos] as V3, quat: [...item.quat] as [number, number, number, number] });
    });
    mesh.castShadow = showy;
    mesh.receiveShadow = showy;
    mesh.userData.batch = batch;
    mesh.computeBoundingSphere();
    group.add(mesh);
    // The stand-in of each copy at a small size on screen: the bounding box of the part, 12 triangles in place of thousands.
    const boxGeom = boxOf(geom);
    const boxMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: mat.metalness, roughness: mat.roughness, side: THREE.DoubleSide, transparent: mat.transparent, opacity: mat.opacity, depthWrite: mat.depthWrite, polygonOffset: true, polygonOffsetFactor: 1.5, polygonOffsetUnits: mat.polygonOffsetUnits });
    if (cut) {
      boxMat.clippingPlanes = [this.clipPlane];
      boxMat.clipShadows = true; // a box cut away casts no shadow
    }
    const box = new THREE.InstancedMesh(boxGeom, boxMat, list.length);
    box.instanceMatrix = mesh.instanceMatrix;
    box.instanceColor = mesh.instanceColor;
    box.castShadow = mesh.castShadow;
    box.receiveShadow = mesh.receiveShadow;
    box.visible = false;
    // Picked as drawn: while the copies are drawn as boxes, a click finds the boxes.
    box.userData.batch = batch;
    box.raycast = (raycaster, hits) => this.raycastBatch(batch, box, raycaster, hits);
    box.computeBoundingSphere();
    group.add(box);
    batch.box = box;
    batch.radius = geom.boundingSphere!.radius;
    batch.centers = new Float32Array(3 * list.length);
    list.forEach((item, k) => this.setCenter(batch, k, item.pos, item.quat));
    mesh.raycast = (raycaster, hits) => this.raycastBatch(batch, mesh, raycaster, hits);
    if (list.length >= 4 && list.length * ((geom.index?.count ?? 0) / 3) > groupTriangles()) this.groupByPlace(batch, group);
    else if (batch.thin) {
      batch.edges = this.batchEdges(batch.thin, mesh, cut, ghost);
      group.add(batch.edges);
    }
    // The fill of a section counts the faces of closed solids only: an open skin would upset the count for every part around it.
    if (cut && !list[0].surface) {
      for (const sm of this.stencilMaterials()) {
        const st = new THREE.InstancedMesh(geom, sm, list.length);
        if (batch.stencils.length) st.instanceMatrix = batch.stencils[0].instanceMatrix;
        st.count = 0;
        st.renderOrder = 1;
        st.frustumCulled = false; // the copies drawn change with the plane
        st.visible = false;
        batch.stencils.push(st);
        group.add(st);
      }
      // The cut faces: one square for each copy across the plane, in the color of the copy (Viewer.cutCopies).
      const capMat = this.capMaterial();
      const cap = new THREE.InstancedMesh(CAP_QUAD, capMat, list.length);
      cap.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(3 * list.length), 3);
      cap.count = 0;
      cap.frustumCulled = false;
      cap.visible = false;
      cap.raycast = () => {};
      cap.onBeforeRender = () => finishCap(capMat, mat, WHITE);
      batch.cap = cap;
      group.add(cap);
    }
  }

  /** A part placed once, or a faint part, as an object of its own. */
  private addPlaced(group: THREE.Group, item: PlacedItem, ghost: boolean, large: boolean, into?: Map<string, ShownObject>): void {
    const { geom, lines } = this.placedGeometry(item);
    const faint = ghost || !!item.faint;
    const { mat, color, showy, cut } = this.placedMaterial(item, geom, faint);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.castShadow = showy;
    mesh.receiveShadow = showy;
    mesh.userData.placedId = item.id;
    if (item.faint) mesh.userData.faint = true;
    mesh.userData.full = true;
    mesh.raycast = treeRaycast;
    const g = new THREE.Group();
    g.position.set(item.pos[0], item.pos[1], item.pos[2]);
    g.quaternion.set(item.quat[0], item.quat[1], item.quat[2], item.quat[3]);
    g.add(mesh);
    let ls: LineSegments2 | null = null;
    if (lines && !showy) {
      const lm = new LineMaterial({ color: COLORS.edge, linewidth: faint ? 1 : 1.35 });
      if (cut) lm.clippingPlanes = [this.clipPlane];
      lm.resolution.set(this.dom.clientWidth, this.dom.clientHeight);
      ls = new LineSegments2(lines, lm);
      if (faint) {
        ls.material.transparent = true;
        ls.material.opacity = 0.3;
      }
      g.add(ls);
    }
    const stencils: THREE.Mesh[] = [];
    let cap: THREE.Mesh | undefined;
    if (cut && !item.surface) {
      // Stencil passes for the cut face, as for a single part: the cap is drawn where the plane is inside a solid.
      // Not for a surface body, which encloses nothing and would upset the count for the parts around it.
      for (const sm of this.stencilMaterials()) {
        const stencil = new THREE.Mesh(geom, sm);
        stencil.renderOrder = 1;
        g.add(stencil);
        stencils.push(stencil);
      }
      // The cut face, in the color of the part (the color of a part changes with a hover or a selection). The
      // square is placed in the world at each frame, from the sphere around the part as the part now stands.
      const capMat = this.capMaterial();
      const square = new THREE.Mesh(CAP_QUAD, capMat);
      square.matrixAutoUpdate = false;
      square.frustumCulled = false;
      square.raycast = () => {};
      square.onBeforeRender = () => {
        const sphere = mesh.geometry.boundingSphere!;
        this.capMatrix(this.capCenter.copy(sphere.center).applyMatrix4(mesh.matrixWorld), sphere.radius, square.matrixWorld);
        finishCap(capMat, mesh.material as THREE.MeshStandardMaterial);
      };
      g.add(square);
      cap = square;
    }
    // A large assembly draws a part placed once by its size on screen too (applyDetail), a faint part as well: a
    // scaled model leaves thousands of small parts faint.
    let box: THREE.Mesh | undefined;
    if (large && !ghost) {
      box = new THREE.Mesh(boxOf(geom), mat);
      box.castShadow = mesh.castShadow;
      box.receiveShadow = mesh.receiveShadow;
      box.visible = false;
      box.userData.placedId = item.id; // picked as drawn: a part drawn as its box is found by its box
      if (item.faint) box.userData.faint = true;
      g.add(box);
    }
    group.add(g);
    into?.set(item.id, { group: g, mesh, lines: ls, color, box, stencils, cap });
  }

  private dropUnusedGeometry(): void {
    const used = new Set<THREE.BufferGeometry>();
    for (const grp of [this.asmGroup, this.contextGroup]) grp.traverse((o) => void ((o as THREE.Mesh).isMesh && used.add((o as THREE.Mesh).geometry)));
    for (const [key, g] of this.placedGeoms) {
      if (used.has(g.geom)) continue;
      g.geom.dispose();
      (g.geom as TreeGeometry).coarse?.dispose();
      g.lines?.dispose();
      this.placedGeoms.delete(key);
    }
  }

  /** Show an assembly (the single part is hidden), or pass null to go back to the single part. */
  setAssembly(items: PlacedItem[] | null): void {
    this.lastPlaced = items;
    this.placedIndex = null;
    const target = this.gizmoTarget;
    this.gizmo?.detach();
    this.setPlacedFaces([]);
    this.placed.clear();
    this.asmGroup.visible = !!items;
    this.partGroup.visible = !items;
    this.applyLighting();
    this.fillPlaced(this.asmGroup, items ?? [], false, this.placed);
    this.dropUnusedGeometry();
    // Results of an analysis showing: the placed parts made again stay hidden under them.
    if (this.studyData) this.drawStudyMesh();
    const box = items ? this.placedBox() : null;
    if (box) {
      const d = box.getSize(new THREE.Vector3()).length();
      if (Math.abs(d - this.bboxDiag) / this.bboxDiag > 0.3) {
        this.bboxDiag = d;
        this.buildGrid(Math.max(50, ...box.max.toArray().map(Math.abs), ...box.min.toArray().map(Math.abs)) * 1.6);
      }
      this.setDepthSphere(box);
    }
    if (this.asmHover && !this.placed.has(this.asmHover)) this.asmHover = null;
    for (const id of [...this.asmSelected]) if (!this.placed.has(id)) this.asmSelected.delete(id);
    this.paintPlaced();
    this.tinted.clear(); // the batches are new, with the colors of the parts
    this.growTrees();
    if (target && this.placed.has(target) && this.gizmo) this.gizmo.attach(this.handleObject(target)!);
    else this.gizmoTarget = null;
    if (this.gizmoHelper) this.gizmoHelper.visible = !!this.gizmoTarget;
    this.needsRender = true;
  }

  /** Faint parts shown around the single part (the rest of an assembly while one of its parts is edited). */
  setContext(items: PlacedItem[] | null): void {
    this.fillPlaced(this.contextGroup, items ?? [], true);
    this.dropUnusedGeometry();
    this.needsRender = true;
  }

  private placedBox(): THREE.Box3 | null {
    const box = new THREE.Box3();
    this.eachPlacedBox((one) => void box.union(one));
    return box.isEmpty() ? null : box;
  }

  /** Call `fn` with the box of each placed part, in the assembly's coordinates (the box object is reused). */
  private eachPlacedBox(fn: (box: THREE.Box3) => void): void {
    const m = new THREE.Matrix4();
    const one = new THREE.Box3();
    for (const o of this.placed.values()) {
      if (o.batch) {
        o.batch.mesh.getMatrixAt(o.index, m);
        fn(one.copy(o.batch.mesh.geometry.boundingBox!).applyMatrix4(m));
        continue;
      }
      o.group.updateMatrixWorld(true);
      fn(one.copy(o.mesh.geometry.boundingBox!).applyMatrix4(o.group.matrixWorld));
    }
  }

  /**
   * The box of the model for the framing of a movie. In an assembly a small part far out from the rest (a stray piece
   * left in the file) is left out: such a piece shrinks the model in the frame, pulls the middle of an orbit off the
   * model and adds empty frames to a section. A part counts as far out when the middle of the part lies outside the
   * bulk of the parts on some axis (the 1st to the 99th percentile of the middles, widened by a quarter of that span at
   * each end), and as small when the part is less than a tenth the size of that bulk. Large parts always count. In an
   * assembly of fewer than 100 parts the percentiles are the outermost parts, and all the parts count.
   */
  framingBox(): THREE.Box3 {
    return this.framing().box;
  }

  /**
   * The model as framed for a movie: the box (framingBox), and points on the outside of the parts within the box. For
   * each of OUTLINE_DIRS directions spread over the sphere the outline holds the corner of a part box that lies
   * farthest out in that direction. The outline follows the model more closely than the corners of the box: a tripod
   * fills the corners of its box on one side only, and an orbit about the axis of the tripod sweeps the empty corners
   * of the box well outside the legs. A single part: the corners of the box of the part.
   */
  private framing(): { box: THREE.Box3; outline: THREE.Vector3[] } {
    const n = this.asmGroup.visible ? this.placed.size : 0;
    const whole = new THREE.Box3().setFromPoints(this.boundsPoints().points);
    const corners = (b: THREE.Box3) => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z));
    if (n === 0) return { box: whole, outline: corners(whole) };
    const boxes = new Float64Array(6 * n);
    let k = 0;
    this.eachPlacedBox((b) => {
      boxes.set([b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z], 6 * k++);
    });
    const keep = new Uint8Array(k).fill(1);
    if (k >= 100) {
      const lo = [0, 0, 0];
      const hi = [0, 0, 0];
      for (let a = 0; a < 3; a++) {
        const mid = new Float64Array(k);
        for (let i = 0; i < k; i++) mid[i] = (boxes[6 * i + a] + boxes[6 * i + 3 + a]) / 2;
        mid.sort();
        const p1 = mid[Math.floor(0.01 * (k - 1))];
        const p99 = mid[Math.ceil(0.99 * (k - 1))];
        lo[a] = p1 - 0.25 * (p99 - p1);
        hi[a] = p99 + 0.25 * (p99 - p1);
      }
      const large = 0.1 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
      for (let i = 0; i < k; i++) {
        const inside = [0, 1, 2].every((a) => {
          const m = (boxes[6 * i + a] + boxes[6 * i + 3 + a]) / 2;
          return m >= lo[a] && m <= hi[a];
        });
        const size = Math.hypot(boxes[6 * i + 3] - boxes[6 * i], boxes[6 * i + 4] - boxes[6 * i + 1], boxes[6 * i + 5] - boxes[6 * i + 2]);
        keep[i] = inside || size > large ? 1 : 0;
      }
    }
    const box = new THREE.Box3();
    const one = new THREE.Box3();
    for (let i = 0; i < k; i++) {
      if (!keep[i]) continue;
      one.min.fromArray(boxes, 6 * i);
      one.max.fromArray(boxes, 6 * i + 3);
      box.union(one);
    }
    if (box.isEmpty()) return { box: whole, outline: corners(whole) };
    // The outline: for each direction u, the corner of a kept part box farthest along u (the middle of the box plus
    // the half sizes, each signed as u is).
    const m = OUTLINE_DIRS;
    const dirs = new Float64Array(3 * m);
    for (let j = 0; j < m; j++) {
      // A Fibonacci sphere: the directions spread evenly over the sphere.
      const z = 1 - (2 * j + 1) / m;
      const r = Math.sqrt(1 - z * z);
      const phi = j * Math.PI * (3 - Math.sqrt(5));
      dirs.set([r * Math.cos(phi), r * Math.sin(phi), z], 3 * j);
    }
    const best = new Float64Array(m).fill(-Infinity);
    const at = new Float64Array(3 * m);
    for (let i = 0; i < k; i++) {
      if (!keep[i]) continue;
      const o = 6 * i;
      const cx = (boxes[o] + boxes[o + 3]) / 2;
      const cy = (boxes[o + 1] + boxes[o + 4]) / 2;
      const cz = (boxes[o + 2] + boxes[o + 5]) / 2;
      const hx = (boxes[o + 3] - boxes[o]) / 2;
      const hy = (boxes[o + 4] - boxes[o + 1]) / 2;
      const hz = (boxes[o + 5] - boxes[o + 2]) / 2;
      for (let j = 0; j < m; j++) {
        const ux = dirs[3 * j];
        const uy = dirs[3 * j + 1];
        const uz = dirs[3 * j + 2];
        const s = cx * ux + cy * uy + cz * uz + hx * Math.abs(ux) + hy * Math.abs(uy) + hz * Math.abs(uz);
        if (s > best[j]) {
          best[j] = s;
          at[3 * j] = cx + (ux < 0 ? -hx : hx);
          at[3 * j + 1] = cy + (uy < 0 ? -hy : hy);
          at[3 * j + 2] = cz + (uz < 0 ? -hz : hz);
        }
      }
    }
    const outline: THREE.Vector3[] = [];
    for (let j = 0; j < m; j++) outline.push(new THREE.Vector3(at[3 * j], at[3 * j + 1], at[3 * j + 2]));
    return { box, outline };
  }

  private paintPlaced(): void {
    // Parts in batches: only the copies whose tint changes are painted again (a batch can hold many thousands).
    const tint = new Set<string>([...this.asmSelected, ...(this.asmHover ? [this.asmHover] : [])]);
    // In the Render view a selected part is tinted lightly, so that its own color (set in the Render panel) still reads.
    const [ks, kh] = this.quick ? [0.12, 0.12] : [0.45, 0.3];
    const touched = new Set<Batch>();
    for (const id of new Set([...this.tinted, ...tint])) {
      const o = this.placed.get(id);
      if (!o?.batch) continue;
      const sel = this.asmSelected.has(id);
      const hov = this.asmHover === id;
      const shade = sel ? o.color.clone().lerp(new THREE.Color(COLORS.select), ks) : hov ? o.color.clone().lerp(new THREE.Color(COLORS.hover), kh) : o.color;
      o.batch.mesh.setColorAt(o.index, shade);
      if (o.batch.groups.length) {
        const g = o.batch.groups[o.batch.where[2 * o.index]].mesh;
        g.setColorAt(o.batch.where[2 * o.index + 1], shade);
        if (g.instanceColor) g.instanceColor.needsUpdate = true;
      }
      touched.add(o.batch);
    }
    for (const b of touched) if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
    this.tinted = new Set([...tint].filter((id) => this.placed.get(id)?.batch));
    for (const [id, o] of this.placed) {
      if (o.batch) continue;
      const mat = o.mesh.material as THREE.MeshStandardMaterial;
      const sel = this.asmSelected.has(id);
      const hov = this.asmHover === id;
      mat.color.copy(sel ? o.color.clone().lerp(new THREE.Color(COLORS.select), ks) : hov ? o.color.clone().lerp(new THREE.Color(COLORS.hover), kh) : o.color);
      if (o.lines) {
        o.lines.material.color.set(sel ? COLORS.select : hov ? COLORS.hover : COLORS.edge);
        o.lines.material.linewidth = sel ? 2.4 : hov ? 2 : 1.35;
      }
    }
    this.dirty = true;
  }

  setPlacedHighlight(hover: string | null, selected: string[]): void {
    if (hover === this.asmHover && selected.length === this.asmSelected.size && selected.every((s) => this.asmSelected.has(s))) return;
    this.asmHover = hover;
    this.asmSelected = new Set(selected);
    this.paintPlaced();
  }

  /** The placed part under the cursor, with the point that was hit. */
  pickPlaced(clientX: number, clientY: number): { id: string; point: V3; tri: number } | null {
    if (!this.asmGroup.visible) return null;
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    // What is drawn at rest is picked: the part itself, or its box while the part is small on screen; a part too small
    // to be drawn is not picked. The nearest hit wins. While the view moves (and for a moment after, which a click
    // with a slight turn of the view or a turn of the wheel brings), the parts are drawn with less detail: boxes, or
    // nothing. The pick takes the detail of the view at rest, so that what is picked does not depend on that moment.
    const moving = this.movingUntil;
    this.movingUntil = 0;
    this.applyDetail();
    const targets: THREE.Object3D[] = [];
    for (const o of this.asmGroup.children) {
      if (o instanceof THREE.InstancedMesh) {
        const b = o.userData.batch as Batch | undefined;
        if (b && ((o === b.mesh && (b.tier === "full" || b.tier === "mid")) || (o === b.box && b.tier === "box"))) targets.push(o);
      } else for (const c of o.children) if (c.userData.placedId && c.visible && !c.userData.faint) targets.push(c); // a faint part is passed over
    }
    const hits = this.raycaster.intersectObjects(targets, false);
    const hit = hits.find((q) => !this.clipped(q.point)); // not a point that the section view has cut away
    let got: { id: string; point: V3; tri: number } | null = null;
    if (hit) {
      const batch = hit.object.userData.batch as Batch | undefined;
      const id = batch ? batch.ids[hit.instanceId ?? -1] : (hit.object.userData.placedId as string);
      // A face is known only on the part itself (mates and measures need the face); a box has none.
      const full = batch ? hit.object === batch.mesh && batch.tier === "full" : !!hit.object.userData.full;
      if (id) got = { id, point: [hit.point.x, hit.point.y, hit.point.z], tri: full ? (hit.faceIndex ?? -1) : -1 };
    }
    // Back to the detail of the moving view, while the view still counts as moving.
    this.movingUntil = moving;
    if (performance.now() < moving) this.applyDetail();
    return got;
  }

  /** Where a placed part is drawn (its place, moved apart in an exploded view), or null if it is not shown. */
  placedPose(id: string): { pos: V3; quat: [number, number, number, number] } | null {
    const o = this.placed.get(id);
    if (!o) return null;
    if (o.batch) return { pos: [...o.pos] as V3, quat: [...o.quat] as [number, number, number, number] };
    o.group.updateMatrixWorld();
    const p = new THREE.Vector3();
    const q = new THREE.Quaternion();
    o.group.matrixWorld.decompose(p, q, new THREE.Vector3());
    return { pos: p.toArray() as V3, quat: [q.x, q.y, q.z, q.w] };
  }

  /**
   * The triangle of the full mesh of a placed part under the pointer, and the point hit, in the coordinates of the
   * assembly: for a part drawn as a box or with its simplified mesh, whose faces the drawing does not know.
   */
  private placedMeshes = new WeakMap<MeshData, THREE.Mesh>();
  pickPlacedMesh(clientX: number, clientY: number, id: string, md: MeshData): { tri: number; point: V3 } | null {
    const pose = this.placedPose(id);
    if (!pose) return null;
    let m = this.placedMeshes.get(md);
    if (!m) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(md.positions, 3));
      g.setIndex(new THREE.BufferAttribute(md.indices, 1));
      g.computeBoundingSphere();
      m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      this.placedMeshes.set(md, m);
    }
    m.position.set(...pose.pos);
    m.quaternion.set(...pose.quat);
    m.updateMatrixWorld(true);
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const hit = this.raycaster.intersectObject(m, false).find((q) => !this.clipped(q.point));
    return hit ? { tri: hit.faceIndex ?? -1, point: hit.point.toArray() as V3 } : null;
  }

  /**
   * Tint single faces of placed parts (the faces of a mate, or the face under the cursor while a mate is made).
   * Each mark names the placed part and the range of the face in the triangle index list of its mesh.
   */
  setPlacedFaces(marks: { id: string; start: number; count: number; color: number }[]): void {
    const key = JSON.stringify(marks);
    if (key === this.faceMarkKey) return;
    this.faceMarkKey = key;
    for (const m of this.faceMarks) {
      m.parent?.remove(m);
      m.geometry.dispose();
    }
    this.faceMarks = [];
    for (const mark of marks) {
      const o = this.placed.get(mark.id);
      if (!o) continue;
      const src = o.batch ? o.batch.mesh.geometry : o.mesh.geometry;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", src.getAttribute("position"));
      geom.setAttribute("normal", src.getAttribute("normal"));
      geom.setIndex(new THREE.BufferAttribute((src.getIndex()!.array as Uint32Array).subarray(mark.start, mark.start + mark.count), 1));
      const mat = new THREE.MeshBasicMaterial({ color: mark.color, transparent: true, opacity: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, depthWrite: false });
      const mesh = new THREE.Mesh(geom, mat);
      if (o.batch) {
        // A part in a batch has no object of its own: the mark is placed where the part is.
        mesh.position.set(o.pos[0], o.pos[1], o.pos[2]);
        mesh.quaternion.set(o.quat[0], o.quat[1], o.quat[2], o.quat[3]);
        this.asmGroup.add(mesh);
      } else o.group.add(mesh);
      this.faceMarks.push(mesh);
    }
    this.needsRender = true;
  }

  /** Where a placed part is drawn now (tests, and the exploded view). */
  placedPosition(id: string): V3 | null {
    const o = this.placed.get(id);
    if (o?.batch) return [...o.pos] as V3;
    const p = o?.group.position;
    return p ? [p.x, p.y, p.z] : null;
  }

  /** Move one placed part without rebuilding the scene (typed values, undo). */
  movePlaced(id: string, pos: V3, quat: [number, number, number, number]): void {
    const o = this.placed.get(id);
    if (!o) return;
    // A part moved out (the exploded view, a typed position) keeps inside the depth range of the view.
    const geom = o.batch ? o.batch.mesh.geometry : o.mesh.geometry;
    this.movedSphere.center.set(pos[0], pos[1], pos[2]);
    this.movedSphere.radius = geom.boundingSphere!.center.length() + geom.boundingSphere!.radius;
    this.depthSphere.union(this.movedSphere);
    if (o.batch) {
      o.pos = [...pos] as V3;
      o.quat = [...quat] as [number, number, number, number];
      const m = matrixOf(pos, quat);
      o.batch.mesh.setMatrixAt(o.index, m);
      o.batch.mesh.instanceMatrix.needsUpdate = true;
      if (o.batch.groups.length) {
        const g = o.batch.groups[o.batch.where[2 * o.index]];
        g.mesh.setMatrixAt(o.batch.where[2 * o.index + 1], m);
        g.mesh.instanceMatrix.needsUpdate = true;
        g.stale = true; // its bounding sphere is made again before the next frame
      }
      this.setCenter(o.batch, o.index, pos, quat);
      if (this.gizmoTarget === id && this.proxy) {
        this.proxy.position.set(pos[0], pos[1], pos[2]);
        this.proxy.quaternion.set(quat[0], quat[1], quat[2], quat[3]);
      }
    } else {
      o.group.position.set(pos[0], pos[1], pos[2]);
      o.group.quaternion.set(quat[0], quat[1], quat[2], quat[3]);
    }
    this.needsRender = true;
  }

  /**
   * The object that the move handle holds for a placed part: the group of the part, or for a part drawn in a
   * batch a stand-in at the place of the part (the batch follows the stand-in, see reportPlaced).
   */
  private handleObject(id: string): THREE.Object3D | null {
    const o = this.placed.get(id);
    if (!o) return null;
    if (!o.batch) return o.group;
    this.proxy ??= new THREE.Group();
    this.proxy.position.set(o.pos[0], o.pos[1], o.pos[2]);
    this.proxy.quaternion.set(o.quat[0], o.quat[1], o.quat[2], o.quat[3]);
    if (this.proxy.parent !== this.asmGroup) this.asmGroup.add(this.proxy);
    return this.proxy;
  }

  /** Put the move or turn handle on a placed part, or take the handle away (id null). Steps are in mm and degrees; 0 moves freely. */
  setPlacedHandle(id: string | null, mode: "translate" | "rotate" = "translate", step = 1, turnStep = 15): void {
    if (!this.gizmo) {
      const tc = new TransformControls(this.camera, this.renderer.domElement);
      raysFromNearPlane(tc.getRaycaster()); // the handle of a part far in front of the camera can be taken too
      tc.setSpace("world");
      tc.setSize(0.9);
      tc.addEventListener("change", () => (this.needsRender = true));
      tc.addEventListener("dragging-changed", (ev: any) => {
        this.controls.enabled = !ev.value;
        if (!ev.value) this.reportPlaced(true);
      });
      tc.addEventListener("objectChange", () => this.reportPlaced(false));
      const helper = tc.getHelper();
      // The stock handle is red, green and blue. Use the axis colors of the rest of the program (orange, blue,
      // violet), which stay apart for red/green color blindness.
      const swap = new Map<number, number>([[0xff0000, COLORS.axisX], [0x00ff00, COLORS.axisY], [0x0000ff, COLORS.axisZ]]);
      helper.traverse((o) => {
        const mat = (o as THREE.Mesh).material as (THREE.MeshBasicMaterial & { _color?: THREE.Color }) | undefined;
        if (!mat?.color) return;
        const to = swap.get(mat.color.getHex());
        if (to === undefined) return;
        mat.color.set(to);
        mat._color?.set(to);
      });
      this.scene.add(helper);
      this.gizmoHelper = helper;
      this.gizmo = tc;
    }
    const o = id ? this.placed.get(id) : undefined;
    if (!o) {
      this.gizmo.detach();
      this.gizmoTarget = null;
      if (this.gizmoHelper) this.gizmoHelper.visible = false; // no handle with nothing to move
    } else {
      if (this.gizmoHelper) this.gizmoHelper.visible = true;
      this.gizmo.setMode(mode);
      this.gizmo.setTranslationSnap(step > 0 ? step : null);
      this.gizmo.setRotationSnap(turnStep > 0 ? (turnStep * Math.PI) / 180 : null);
      this.gizmo.attach(this.handleObject(id!)!);
      this.gizmoTarget = id;
    }
    this.needsRender = true;
  }

  private reportPlaced(done: boolean): void {
    const o = this.gizmoTarget ? this.placed.get(this.gizmoTarget) : undefined;
    if (!o) return;
    const held = o.batch ? this.proxy! : o.group;
    const p = held.position;
    const q = held.quaternion;
    if (o.batch) this.movePlaced(this.gizmoTarget!, [p.x, p.y, p.z], [q.x, q.y, q.z, q.w]); // the batch follows the stand-in
    this.onPlacedChange?.(this.gizmoTarget!, [p.x, p.y, p.z], [q.x, q.y, q.z, q.w], done);
  }

  /** True while the cursor is on the move or turn handle, or drags it: a click then belongs to the handle. */
  get handleBusy(): boolean {
    return !!this.gizmo && !!this.gizmoTarget && (this.gizmo.dragging || this.gizmo.axis !== null);
  }

  /** Render immediately (used before reading the canvas for a screenshot). */
  renderNow(): void {
    this.draw();
  }
}

function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-6))));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}
