// Movies of the model: the camera turning once around the model (an orbit), the same orbit with the parts of an
// assembly drawn apart and back together (an exploded orbit), or the section plane sweeping across the model along one
// axis. Each frame is drawn as a picture is (Viewer.beginMovie) and handed to the video encoder
// of the browser (WebCodecs) through mediabunny, which writes the file. A movie is 4K (3840 by 2160 pixels) and MP4,
// in H.264 (or H.265 on a computer with no H.264 encoder); WebM (VP9 or VP8) only on a computer that cannot make MP4.
// A movie of the modes of an analysis (makeModeMovie) shows the shapes of several modes side by side, each moving.
import { BufferTarget, CanvasSource, Mp4OutputFormat, Output, QUALITY_HIGH, WebMOutputFormat, getFirstEncodableVideoCodec } from "mediabunny";
import type { Section, Viewer } from "./viewer.ts";
import type { V3 } from "./model.ts";

export type MovieKind = "orbit" | "explode" | "section";
export type SweepFrom = "high" | "low";
/** What the moving plane does: removes the model (the whole model first, the last slice at the end) or reveals the model (the first slice first, the whole model at the end). */
export type SweepMode = "remove" | "reveal";

/** The names of the two ends of each axis, in the order the movie panel shows them (the views of Mill: Right is +X, Back +Y, Top +Z). */
export const SWEEP_ENDS: Record<Section["axis"], [SweepFrom, string][]> = {
  x: [["low", "Left"], ["high", "Right"]],
  y: [["low", "Front"], ["high", "Back"]],
  z: [["high", "Top"], ["low", "Bottom"]],
};

export interface MovieSettings {
  kind: MovieKind;
  /** The axis along which the section plane sweeps. */
  axis: Section["axis"];
  /** The end of the axis where the section starts: high is the right, back or top of the model (+X, +Y, +Z), low the left, front or bottom. */
  from: SweepFrom;
  /** Whether the plane removes the model or reveals the model as the plane moves. */
  sweep: SweepMode;
  /** The color behind the model, as #rrggbb. */
  background: string;
  /** The length in seconds. */
  seconds: number;
  /** The shadow on the ground (the Render view). */
  shadow: boolean;
  /** How far apart the parts are drawn halfway round an exploded orbit, as on the Explode slider of an assembly (0 to 1). */
  explode: number;
}

export const MOVIE_DEFAULTS: MovieSettings = { kind: "orbit", axis: "x", from: "high", sweep: "remove", background: "#ffffff", seconds: 8, shadow: true, explode: 0.6 };
/** The width of a movie in pixels: 4K, 3840 by 2160. */
export const MOVIE_WIDTH = 3840;
/** Frames per second. */
export const MOVIE_FPS = 30;

export interface MovieHooks {
  /** Called after each frame. */
  progress(done: number, total: number): void;
  /** True once the user asked to stop. */
  stopped(): boolean;
  /** The exploded view of an assembly: set the parts apart (0 to 1), and the setting of the window, put back at the end. */
  explode?: { set(amount: number): void; was: number };
  /** The point an orbit turns about: for an assembly the middle of its parts (Assembly.middle); else the middle of the framed model. */
  pivot?: V3 | null;
}

export interface MovieFile {
  data: ArrayBuffer;
  ext: "mp4" | "webm";
  mime: string;
}

/** The size of the frames: the width asked, even, and 16:9. */
export function movieSize(width: number): [number, number] {
  const w = Math.max(64, Math.round(width / 2) * 2);
  return [w, Math.max(36, Math.round((w * 9) / 16 / 2) * 2)];
}

/** `v` turned by `angle` (radians) around the axis `k` (a unit vector). */
function turned(v: V3, k: V3, angle: number): V3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dot = v[0] * k[0] + v[1] * k[1] + v[2] * k[2];
  const cross: V3 = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
  return [0, 1, 2].map((a) => v[a] * c + cross[a] * s + k[a] * dot * (1 - c)) as V3;
}

/**
 * The offset of the section plane at a moment `t` of the sweep (0 to 1): from just past the end of the model where
 * the sweep starts, with all of the model in view, to just short of the other end, with the last slice in view.
 */
export function sweepOffset(t: number, lo: number, hi: number, from: SweepFrom = "high"): number {
  const span = Math.max(1e-6, hi - lo);
  const start = from === "high" ? hi + 0.01 * span : lo - 0.01 * span;
  const end = from === "high" ? lo + 0.02 * span : hi - 0.02 * span;
  return start + (end - start) * t;
}

/**
 * The section of the sweep at a moment `t`. To remove, the plane keeps the side of the model away from the start. To
 * reveal, the plane keeps the side the plane has passed: the removal from the other end, run backward.
 */
export function sweepSection(t: number, lo: number, hi: number, axis: Section["axis"], from: SweepFrom, mode: SweepMode = "remove"): Section {
  if (mode === "reveal") return sweepSection(1 - t, lo, hi, axis, from === "high" ? "low" : "high");
  return { axis, offset: sweepOffset(t, lo, hi, from), flip: from === "low" };
}

/**
 * How far apart the parts are at a moment `t` of an exploded orbit (0 to 1): together at the start, at `peak` halfway
 * round, together again at the end, smoothly at both ends, so that the movie plays in a loop.
 */
export function explodeAt(t: number, peak: number): number {
  return peak * Math.sin(Math.PI * t) ** 2;
}

/** The file a movie is written into: MP4 in H.264 or H.265 where the computer can encode either, else WebM. */
async function openOutput(width: number, height: number) {
  const codec = await getFirstEncodableVideoCodec(["avc", "hevc", "vp9", "vp8"], { width, height, quality: QUALITY_HIGH });
  if (!codec) throw new Error("This computer cannot make video files");
  const mp4 = codec === "avc" || codec === "hevc";
  const target = new BufferTarget();
  const output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: "in-memory" }) : new WebMOutputFormat(), target });
  return { codec, mp4, target, output };
}

/**
 * Make a movie of the view, 4K unless a width is given (the tests make small movies). Returns the file, or null if
 * the user stopped the movie.
 */
export async function makeMovie(viewer: Viewer, s: MovieSettings, hooks: MovieHooks, w = MOVIE_WIDTH): Promise<MovieFile | null> {
  const [width, height] = movieSize(w);
  const { codec, mp4, target, output } = await openOutput(width, height);
  const view = viewer.getView();
  const before = viewer.getSection();
  const apart = s.kind === "explode" ? hooks.explode : undefined;
  const orbit = s.kind === "orbit" || s.kind === "explode";
  // An exploded orbit is framed with the parts farthest apart, so that no part leaves the frame.
  apart?.set(s.explode);
  const frames = viewer.beginMovie(width, height, s.shadow, s.background);
  try {
    const source = new CanvasSource(frames.canvas, { codec, quality: QUALITY_HIGH, keyFrameInterval: 2 });
    output.addVideoTrack(source, { frameRate: MOVIE_FPS });
    await output.start();
    const total = Math.max(2, Math.round(s.seconds * MOVIE_FPS));
    const up: V3 = view.up ?? [0, 0, 1];
    const [lo, hi] = frames.range(s.axis);
    // An orbit: one full turn around the up direction through the pivot, from the view of the window, at one zoom, the
    // largest at which the model stays in the frame all the way around. A section: the view of the window, with the
    // model in the middle.
    const about = orbit && hooks.pivot ? hooks.pivot : frames.center;
    const dirs = Array.from({ length: total }, (_, k) => turned(view.dir, up, (2 * Math.PI * k) / total));
    const zoom = orbit ? Math.min(...dirs.map((d) => frames.zoomToFit(d, about))) : frames.zoomToFit(view.dir);
    if (s.kind === "section") frames.aim(view.dir, frames.center, zoom);
    for (let k = 0; k < total; k++) {
      if (orbit) {
        apart?.set(explodeAt(k / total, s.explode));
        frames.aim(dirs[k], about, zoom);
      } else {
        viewer.setSection(sweepSection(k / (total - 1), lo, hi, s.axis, s.from, s.sweep));
      }
      frames.draw();
      await source.add(k / MOVIE_FPS, 1 / MOVIE_FPS);
      hooks.progress(k + 1, total);
      // Let the window show the progress and take a click on Stop.
      await new Promise((r) => setTimeout(r, 0));
      if (hooks.stopped()) {
        await output.cancel();
        return null;
      }
    }
    await output.finalize();
    return { data: target.buffer!, ext: mp4 ? "mp4" : "webm", mime: mp4 ? "video/mp4" : "video/webm" };
  } finally {
    viewer.setSection(before);
    frames.end();
    apart?.set(apart.was);
  }
}

/** One panel of a movie of the modes: the motion of the mode at its peak, the colors (sRGB), the label. */
export interface ModePanel {
  /** The motion of each vertex at the peak of the swing, as drawn (exaggerated), mm. */
  move: Float32Array;
  /** The color of each vertex, sRGB 0 to 1. */
  colors: Float32Array;
  /** The frequency of the mode, Hz. */
  frequency: number;
  /** The label in the corner of the panel, such as "Mode 1   123.5 Hz". */
  label: string;
}

/** A movie of the modes of an analysis: the surface as made, its triangles, and one panel for each mode. */
export interface ModeMovie {
  /** The positions of the vertices as made, mm. */
  base: Float32Array;
  indices: Uint32Array;
  panels: ModePanel[];
  /** The length in seconds. */
  seconds: number;
  /** The color behind the model, as #rrggbb. */
  background: string;
  /** The period of the lowest mode on the screen, s, as the window shows a moving mode. */
  period: number;
}

/**
 * The fewest frames per swing of the highest mode in a movie of the modes. With fewer, a swing looks like a flicker
 * between two shapes; the lowest mode then swings more slowly than in the window, to keep the modes in their ratio.
 */
export const MODE_MIN_FRAMES = 8;

/**
 * The periods on the screen of the modes of a movie, s. They keep the ratio of the frequencies: a mode at twice the
 * frequency swings twice as fast. The lowest mode swings in `period`, or more slowly when the highest would otherwise
 * swing in fewer than MODE_MIN_FRAMES frames.
 */
export function modePeriods(frequencies: number[], period: number): number[] {
  const f = frequencies.map((x) => (x > 0 ? x : 0));
  const lo = Math.min(...f.filter((x) => x > 0));
  const hi = Math.max(...f);
  if (!(lo > 0)) return f.map(() => period);
  const slowest = Math.max(period, (MODE_MIN_FRAMES / MOVIE_FPS) * (hi / lo));
  return f.map((x) => (x > 0 ? (slowest * lo) / x : slowest));
}

/**
 * The grid of the panels of a movie of `n` modes in a frame `width` by `height`: the columns and rows that draw the
 * model largest, for a model that spans `across` by `up` in the view (the extents along the axes of the screen).
 */
export function modeGrid(n: number, width: number, height: number, across: number, up: number): { cols: number; rows: number } {
  let best = { cols: n, rows: 1, scale: -1 };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    if (cols > 1 && (cols - 1) * rows >= n) continue; // a column fewer holds them all
    const scale = Math.min(width / cols / Math.max(across, 1e-9), height / rows / Math.max(up, 1e-9));
    if (scale > best.scale * (1 + 1e-9)) best = { cols, rows, scale };
  }
  return { cols: best.cols, rows: best.rows };
}

/** Whether a #rrggbb color is dark: the labels are drawn light on it. */
function isDark(color: string): boolean {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!m) return false;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45;
}

/**
 * A movie of the modes of an analysis, 4K unless a width is given: one panel for each mode, in a grid, each with the
 * shape of its mode swinging back and forth about the shape as made, seen as the window shows the model, all at one
 * scale. The modes swing at speeds in the ratio of their frequencies (modePeriods), each from the shape as made at the
 * start. A label in the corner of each panel names the mode and its frequency. The study mesh of the viewer is left
 * showing the last panel: the caller draws its own results again. Returns the file, or null if the user stopped the
 * movie.
 */
export async function makeModeMovie(viewer: Viewer, m: ModeMovie, hooks: Pick<MovieHooks, "progress" | "stopped">, w = MOVIE_WIDTH): Promise<MovieFile | null> {
  const [width, height] = movieSize(w);
  const n = m.panels.length;
  if (!n) throw new Error("No modes to show");
  const view = viewer.getView();
  const up: V3 = view.up ?? [0, 0, 1];
  // The axes of the screen as the movie camera takes them (three.js lookAt: x across the up direction, y up the frame).
  const z = normalized(view.dir);
  let x = cross(up, z);
  if (Math.hypot(...x) < 1e-6) x = cross(Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], z);
  x = normalized(x);
  const y = cross(z, x);
  // The box of the model over the whole swing of every mode shown: the shape as made, plus and minus each motion.
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.base.length; i += 3)
    for (let c = 0; c < 3; c++) {
      let a = m.base[i + c];
      let b = a;
      for (const p of m.panels) {
        a = Math.min(a, m.base[i + c] - Math.abs(p.move[i + c]));
        b = Math.max(b, m.base[i + c] + Math.abs(p.move[i + c]));
      }
      lo[c] = Math.min(lo[c], a);
      hi[c] = Math.max(hi[c], b);
    }
  const corners: V3[] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]]);
  const mid: V3 = [0, 1, 2].map((c) => (lo[c] + hi[c]) / 2) as V3;
  const extent = (a: V3) => 2 * Math.max(...corners.map((q) => Math.abs((q[0] - mid[0]) * a[0] + (q[1] - mid[1]) * a[1] + (q[2] - mid[2]) * a[2])));
  const { cols, rows } = modeGrid(n, width, height, extent(x), extent(y));
  // The panels fill the frame; a panel takes whole pixels, and the grid sits in the middle of the frame.
  const pw = Math.floor(width / cols);
  const ph = Math.floor(height / rows);
  const x0 = Math.floor((width - pw * cols) / 2);
  const y0 = Math.floor((height - ph * rows) / 2);
  const { codec, mp4, target, output } = await openOutput(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  // The label: Charter, as in the figures, about 13 points at 300 dpi on a 4K frame, 6 points in from the corner.
  const font = Math.round(height / 41);
  const inset = Math.round(font * 0.45);
  const pad = Math.round(font * 0.3);
  const dark = isDark(m.background);
  const colors = m.panels.map((p) => srgbToLinear(p.colors));
  const periods = modePeriods(m.panels.map((p) => p.frequency), m.period);
  const pos = new Float32Array(m.base.length);
  viewer.setStudyMesh({ positions: m.base.slice(), indices: m.indices, colors: m.panels[0].colors });
  const frames = viewer.beginMovie(pw, ph, false, m.background, corners);
  try {
    const source = new CanvasSource(canvas, { codec, quality: QUALITY_HIGH, keyFrameInterval: 2 });
    output.addVideoTrack(source, { frameRate: MOVIE_FPS });
    await output.start();
    const total = Math.max(2, Math.round(m.seconds * MOVIE_FPS));
    frames.aim(view.dir, mid, frames.zoomToFit(view.dir, mid));
    for (let k = 0; k < total; k++) {
      const t = k / MOVIE_FPS;
      ctx.fillStyle = m.background;
      ctx.fillRect(0, 0, width, height);
      for (let j = 0; j < n; j++) {
        const s = Math.sin((2 * Math.PI * t) / periods[j]);
        const move = m.panels[j].move;
        for (let i = 0; i < pos.length; i++) pos[i] = m.base[i] + s * move[i];
        viewer.moveStudyMesh(pos);
        viewer.paintStudyMesh(colors[j]);
        frames.draw();
        const px = x0 + (j % cols) * pw;
        const py = y0 + Math.floor(j / cols) * ph;
        ctx.drawImage(frames.canvas, px, py);
        // The label in the upper left corner, on a translucent backing of the background color.
        ctx.font = `${font}px Charter, "PT Serif", Palatino, Georgia, serif`;
        ctx.textBaseline = "top";
        const tw = ctx.measureText(m.panels[j].label).width;
        ctx.globalAlpha = 0.72;
        ctx.fillStyle = m.background;
        ctx.fillRect(px + inset, py + inset, tw + 2 * pad, font + 2 * pad);
        ctx.globalAlpha = 1;
        ctx.fillStyle = dark ? "#d8d8d8" : "#222222";
        ctx.fillText(m.panels[j].label, px + inset + pad, py + inset + pad + Math.round(font * 0.08));
      }
      await source.add(k / MOVIE_FPS, 1 / MOVIE_FPS);
      hooks.progress(k + 1, total);
      // Let the window show the progress and take a click on Stop.
      await new Promise((r) => setTimeout(r, 0));
      if (hooks.stopped()) {
        await output.cancel();
        return null;
      }
    }
    await output.finalize();
    return { data: target.buffer!, ext: mp4 ? "mp4" : "webm", mime: mp4 ? "video/mp4" : "video/webm" };
  } finally {
    frames.end();
  }
}

/** Colors from sRGB to linear light (0 to 1), as the viewer keeps the colors of its meshes. */
export function srgbToLinear(colors: Float32Array): Float32Array {
  return colors.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
}

function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalized(a: V3): V3 {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
