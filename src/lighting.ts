// The lighting of the Render view: four set-ups, each a room that the parts reflect, a key lamp that casts the
// shadow on the floor, and the fill lamps beside the eye. A turn swings the lamp and the room about the vertical
// together, to move a highlight off a face or the shadow to another side. Z is up.
import * as THREE from "three";

export type LightPreset = "studio" | "soft" | "dramatic" | "daylight";

export const LIGHT_PRESETS: { id: LightPreset; label: string; note: string }[] = [
  { id: "studio", label: "Studio", note: "A gray room with a soft box overhead and strips at the sides: clear contrast on metals" },
  { id: "soft", label: "Soft", note: "A bright room with large lights: low contrast and a light shadow, for documents" },
  { id: "dramatic", label: "Dramatic", note: "A dark room with one strong light from the side: deep shadows and bright edges" },
  { id: "daylight", label: "Daylight", note: "A clear sky, pale ground and a low sun: a crisp shadow and warm light" },
];

/** A panel of light in the room: width, height, brightness, where it stands and the point it faces. */
type Panel = [w: number, h: number, power: number, at: [number, number, number], look: [number, number, number], color?: number];

export interface LightRig {
  /** The room around the part, or a sky from zenith to horizon with the ground below. */
  room: { color: number } | { zenith: number; horizon: number; ground: number };
  panels: Panel[];
  /** The key lamp: where it shines from (before the turn), its color and strength, and how soft its shadow is. */
  key: { from: [number, number, number]; color: number; intensity: number; blur: number };
  /** The sky light (sky and ground colors, strength), the fill lamps beside the eye (a fraction of the working
   * strength), the darkness of the shadow on the floor, and the exposure of the picture. */
  sky: [number, number, number];
  fill: number;
  shadow: number;
  exposure: number;
}

export const RIGS: Record<LightPreset, LightRig> = {
  studio: {
    room: { color: 0x808285 },
    panels: [
      [14, 10, 1.9, [0, 1, 12], [0, 0, 0]], // the soft box overhead
      [2.5, 12, 2.2, [-13, -6, 3], [0, 0, 2]], // a strip at the left
      [2.5, 12, 1.4, [13, -4, 3], [0, 0, 2]], // a weaker strip at the right
      [30, 30, 0.6, [0, 0, -9], [0, 0, 0]], // the floor, which lights the undersides a little
    ],
    key: { from: [-0.7, -0.25, 1], color: 0xffffff, intensity: 1.5, blur: 5 },
    sky: [0xffffff, 0xb4bcc7, 0.55],
    fill: 0.3,
    shadow: 0.26,
    exposure: 1,
  },
  soft: {
    room: { color: 0xa9abae },
    panels: [
      [28, 24, 1.5, [0, 0, 12], [0, 0, 0]],
      [6, 14, 1.4, [-13, -6, 3], [0, 0, 2]],
      [6, 14, 1.2, [13, -4, 3], [0, 0, 2]],
      [30, 30, 0.9, [0, 0, -9], [0, 0, 0]],
    ],
    key: { from: [-0.5, -0.4, 1.4], color: 0xffffff, intensity: 0.8, blur: 10 },
    sky: [0xffffff, 0xc9cfd8, 0.85],
    fill: 0.45,
    shadow: 0.14,
    exposure: 1,
  },
  dramatic: {
    room: { color: 0x34363b },
    panels: [
      [7, 14, 4.2, [-13, -5, 6], [0, 0, 1]], // one tall soft box at the left
      [1.5, 12, 1.6, [11, 9, 4], [0, 0, 2]], // a thin rim light behind at the right
      [16, 16, 0.45, [0, 0, 13], [0, 0, 0]], // a dim panel overhead, so top faces are not black
      [30, 30, 0.15, [0, 0, -9], [0, 0, 0]],
    ],
    key: { from: [-1, -0.35, 0.65], color: 0xffffff, intensity: 2.4, blur: 3 },
    sky: [0xffffff, 0x6d737c, 0.2],
    fill: 0.12,
    shadow: 0.42,
    exposure: 1,
  },
  daylight: {
    room: { zenith: 0xdadcdf, horizon: 0xeff0f1, ground: 0x96928b },
    panels: [[2.2, 2.2, 9, [-11, -9, 10], [0, 0, 0], 0xfff3df]], // the sun, low and warm, where the key lamp is
    key: { from: [-0.8, -0.65, 0.75], color: 0xfff1dc, intensity: 2.6, blur: 1.5 },
    sky: [0xf2f3f5, 0xa29c92, 0.6],
    fill: 0.15,
    shadow: 0.36,
    exposure: 1,
  },
};

/** The color temperature at which the lights keep the colors of their set-up, in kelvin. */
export const NEUTRAL_K = 6500;
export const MIN_K = 2500;
export const MAX_K = 10000;

/** The color of a black body at `k` kelvin, in linear sRGB (after Tanner Helland's fit to the Planck colors). */
function blackBody(k: number): THREE.Color {
  const t = k / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const c = (v: number) => Math.min(255, Math.max(0, v)) / 255;
  return new THREE.Color().setRGB(c(r), c(g), c(b), THREE.SRGBColorSpace);
}

/** The tint that turns the lights from NEUTRAL_K to `k` kelvin: white at NEUTRAL_K, the brightness held. The tint is
 *  half that of a black body, as a camera that partly corrects its white balance would see it, so that a metal at the
 *  ends of the range still looks like the same metal. */
export function kelvinTint(k: number): THREE.Color {
  const w = blackBody(NEUTRAL_K), c = blackBody(k);
  const t = new THREE.Color(c.r / w.r, c.g / w.g, c.b / w.b).lerp(new THREE.Color(1, 1, 1), 0.5);
  const lum = 0.2126 * t.r + 0.7152 * t.g + 0.0722 * t.b;
  return t.multiplyScalar(1 / lum);
}

/** The room of a set-up as a scene, for the environment map, with every color multiplied by `tint`. */
export function rigScene(rig: LightRig, tint = new THREE.Color(1, 1, 1)): THREE.Scene {
  const scene = new THREE.Scene();
  const geom = new THREE.SphereGeometry(20, 48, 24);
  if ("color" in rig.room) {
    scene.add(new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ color: new THREE.Color(rig.room.color).multiply(tint), side: THREE.BackSide })));
  } else {
    // A sky: the zenith color overhead, the horizon color low down, the ground below the horizon.
    const { zenith, horizon, ground } = rig.room;
    const z = new THREE.Color(zenith), hz = new THREE.Color(horizon), g = new THREE.Color(ground);
    const pos = geom.getAttribute("position");
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      // The sphere of three.js has its poles on Y; the room is turned below so that they lie on Z.
      const up = pos.getY(i) / 20;
      if (up >= 0) c.copy(hz).lerp(z, Math.pow(up, 0.6));
      else c.copy(hz).lerp(g, Math.min(1, -up * 6));
      c.multiply(tint);
      colors.set([c.r, c.g, c.b], 3 * i);
    }
    geom.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const sky = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }));
    sky.rotation.x = Math.PI / 2;
    scene.add(sky);
  }
  for (const [w, h, power, at, look, color] of rig.panels) {
    const lamp = new THREE.Color(color ?? 0xffffff).multiply(tint).multiplyScalar(power);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: lamp, side: THREE.DoubleSide }));
    m.position.set(...at);
    m.lookAt(...look);
    scene.add(m);
  }
  return scene;
}

/** The direction the key lamp shines from, after a turn of `turn` degrees about Z. */
export function keyFrom(rig: LightRig, turn: number): THREE.Vector3 {
  return new THREE.Vector3(...rig.key.from).normalize().applyAxisAngle(new THREE.Vector3(0, 0, 1), (turn * Math.PI) / 180);
}
