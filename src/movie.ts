// Movies of the model: the camera turning once around the model (an orbit), the same orbit with the parts of an
// assembly drawn apart and back together (an exploded orbit), or the section plane sweeping across the model along one
// axis. Each frame is drawn as a picture is (Viewer.beginMovie) and handed to the video encoder
// of the browser (WebCodecs) through mediabunny, which writes the file. A movie is 4K (3840 by 2160 pixels) and MP4,
// in H.264 (or H.265 on a computer with no H.264 encoder); WebM (VP9 or VP8) only on a computer that cannot make MP4.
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

/**
 * Make a movie of the view, 4K unless a width is given (the tests make small movies). Returns the file, or null if
 * the user stopped the movie.
 */
export async function makeMovie(viewer: Viewer, s: MovieSettings, hooks: MovieHooks, w = MOVIE_WIDTH): Promise<MovieFile | null> {
  const [width, height] = movieSize(w);
  const codec = await getFirstEncodableVideoCodec(["avc", "hevc", "vp9", "vp8"], { width, height, quality: QUALITY_HIGH });
  if (!codec) throw new Error("This computer cannot make video files");
  const mp4 = codec === "avc" || codec === "hevc";
  const target = new BufferTarget();
  const output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: "in-memory" }) : new WebMOutputFormat(), target });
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
