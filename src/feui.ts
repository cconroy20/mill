// The Analyze tool: a study of the part by finite elements. A click on a face gives the face the role chosen in the
// panel: held fixed, loaded or probed for the stress study (fe.ts); held at a temperature, heated or cooled by the air
// for the heat study (feheat.ts). Gravity can act along an axis. With held faces and a heat study, the temperature also
// strains the part. A study of the natural frequencies finds the lowest modes of the held part (fe.ts solveModes). The
// study runs on a kernel process of its own (fekernel.ts; gmsh meshes the part in the desktop app). The panel then
// shows the displacement, the stress or the temperature in color, with the motion, the tilt and the temperature of each
// probed face; for the modes, the frequencies and the shape of each mode, moving. This file holds the interface and has
// no dependency on the geometry library.
import type { ProbeResult } from "./fe.ts";
import type { FEStudy, SolverOptions, StudyProgress, StudyResult } from "./fekernel.ts";
import type { V3 } from "./model.ts";
import { MATERIAL_LIBRARY } from "./materials.ts";
import { fmtNum, h } from "./util.ts";
import type { Viewer } from "./viewer.ts";
import { MOVIE_FPS, makeModeMovie } from "./movie.ts";
import type { MovieFile, MovieHooks } from "./movie.ts";

export type Role = "hold" | "load" | "probe" | "temp" | "heat" | "cool";
export type Gravity = "" | "-z" | "+z" | "-x" | "+x" | "-y" | "+y";
export type Show = "displacement" | "stress" | "temperature";
/** A study of the response to loads and heat, or of the natural frequencies. */
export type StudyKind = "loads" | "modes";
/** The fineness of the mesh: the automatic size of the elements times MESH_FACTOR. */
export type MeshLevel = "coarse" | "standard" | "fine";
export const MESH_FACTOR: Record<MeshLevel, number> = { coarse: 2, standard: 1, fine: 0.5 };
/** How a mode shape shows: moving back and forth, held at its peak, or the shape as made. */
export type ModeMotion = "moving" | "still" | "made";
/** The most modes a study finds. */
export const MAX_MODES = 30;
/** The fields of the advanced section, the settings of the solvers (SolverOptions). */
export type SolverField = "tol" | "steps" | "modesTol" | "modesSteps" | "threads" | "memory";
export const SOLVER_FIELDS: SolverField[] = ["tol", "steps", "modesTol", "modesSteps", "threads", "memory"];
const noSolverText = (): Record<SolverField, string> => ({ tol: "", steps: "", modesTol: "", modesSteps: "", threads: "", memory: "" });
/** The period of the motion of a mode shape on the screen, ms. */
const MODE_PERIOD = 1200;
/** The most modes in a movie of the modes, one panel each. */
export const MAX_MOVIE_MODES = 12;

/** What a study needs of the app, for a part and for an assembly alike. */
export interface StudyDeps {
  viewer: Viewer;
  host: HTMLElement;
  onChange: () => void;
  /** Make a movie and save it as `name` plus the extension (exports.ts saveMovie): the path saved, or null. */
  saveMovie?: (name: string, frames: number, make: (hooks: Pick<MovieHooks, "progress" | "stopped">, width?: number) => Promise<MovieFile | null>) => Promise<string | null>;
  /** The name of the part or the assembly, for the names of files. */
  baseName?: () => string;
}

export interface AnalyzeDeps extends StudyDeps {
  kernel: {
    feInput(faceIds: number[]): Promise<{ brep: string; places: number[] }>;
    feSolve(study: FEStudy, onProgress?: (p: StudyProgress) => void): Promise<StudyResult>;
  };
  /** The part's material, if the part has one. */
  material: () => { name: string; density: number } | null;
  /** The solid as built last: volume (mm³), area (mm²) and box. */
  solid: () => { volume: number; area: number; bbox: { min: V3; max: V3 } | null } | null;
}

/**
 * The colors of the faces in the study, apart for a red/green color-blind eye (each pair differs by ΔE ≥ 20 under
 * protan and deutan simulation, and from the gray of the part): held navy, loaded vermilion, probed yellow, held at a
 * temperature near-black, heated reddish purple, cooled sky blue.
 */
export const ROLE_COLOR: Record<Role, string> = { hold: "#004c8c", load: "#d55e00", probe: "#e0c000", temp: "#222222", heat: "#cc79a7", cool: "#56b4e9" };

/**
 * Typical Poisson's ratios by family, the first value of the field; the field can be changed. The material library
 * holds no Poisson's ratio, so other families start at 0.3.
 */
export const POISSON: Record<string, number> = { Aluminum: 0.33, Steel: 0.29, "Stainless steel": 0.29, Titanium: 0.34, "Copper alloys": 0.34 };

/** The color map of the results: dark navy for the least to pale yellow for the most, with lightness rising throughout. */
const RAMP: [number, number, number][] = [
  [0x1b, 0x2a, 0x5c],
  [0x3a, 0x5f, 0xa8],
  [0x9a, 0x86, 0xa6],
  [0xe0, 0x8a, 0x3c],
  [0xf6, 0xe3, 0xa1],
];
export function rampColor(t: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, t)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(x));
  const f = x - i;
  return [0, 1, 2].map((c) => (RAMP[i][c] + f * (RAMP[i + 1][c] - RAMP[i][c])) / 255) as [number, number, number];
}
const RAMP_CSS = `linear-gradient(to right, ${RAMP.map((c) => `rgb(${c.join(",")})`).join(", ")})`;

export const GRAVITY: Record<Exclude<Gravity, "">, V3> = { "-z": [0, 0, -1], "+z": [0, 0, 1], "-x": [-1, 0, 0], "+x": [1, 0, 0], "-y": [0, -1, 0], "+y": [0, 1, 0] };
/** Standard gravity, mm/s². */
export const G0 = 9806.65;
export const ARCSEC = (180 / Math.PI) * 3600;
export const THERMAL: Role[] = ["temp", "heat", "cool"];
/** The loads and the heat of a new study, as the text of the fields. */
export const STUDY_START = { force: [0, 0, -100] as V3, tempT: "20", power: "1", filmH: "5", air: "20", ref: "20", modes: "6" };

/** A round number near v: 1, 2 or 5 times a power of ten. */
export function nice(v: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

/** Numbers with a true minus sign, to three significant figures of `scale` (by default the largest) and at most three decimals. */
export function fmtSet(xs: number[], scale = Math.max(...xs.map(Math.abs))): string[] {
  const d = scale > 0 ? Math.min(3, Math.max(0, 2 - Math.floor(Math.log10(scale)))) : 0;
  return xs.map((x) => fmtNum(x, d).replace("-", "−"));
}

/** A length in micrometers below a millimeter, else in millimeters. */
export function fmtSmall(mm: number): string {
  return Math.abs(mm) < 1 ? `${fmtSet([mm * 1000])[0]} µm` : `${fmtSet([mm])[0]} mm`;
}

/** The time of a study: seconds below two minutes, else minutes. */
export function fmtWall(ms: number): string {
  return ms < 120000 ? `${fmtNum(ms / 1000, 1)} s` : `${fmtNum(ms / 60000, 1)} min`;
}

/** A number typed in a field, or NaN. */
export const num = (s: string) => (s.trim() === "" ? NaN : Number(s));

/** The results of a study as the panel keeps them: the time of the run, and for an assembly the model as joined. */
export type ShownResult = StudyResult & { wall: number; model?: { solids: number; bodies: number; springs: number; bonded: number }; springs?: { name: string; axial: number; shear: number; length: number; ground: boolean }[] };

/**
 * The panel of a study and its results, for a part (AnalyzeTool) and for an assembly (feasmui.ts). The faces of the
 * study are kept by a key of type K: a face id for a part, a placement and a face for an assembly.
 */
export abstract class StudyTool<K> {
  active = false;
  protected d: StudyDeps;
  protected panel: HTMLElement | null = null;
  protected role: Role = "hold";
  protected faces: Record<Role, Set<K>> = { hold: new Set(), load: new Set(), probe: new Set(), temp: new Set(), heat: new Set(), cool: new Set() };
  protected force: V3 = STUDY_START.force.slice() as V3;
  protected gravity: Gravity = "";
  protected tempT = STUDY_START.tempT;
  protected power = STUDY_START.power;
  protected filmH = STUDY_START.filmH;
  protected air = STUDY_START.air;
  protected coolRest = false;
  protected size: number | null = null;
  protected ref = STUDY_START.ref;
  protected running = false;
  protected error = "";
  protected seq = 0;
  protected result: ShownResult | null = null;
  protected show: Show = "displacement";
  protected deformed = true;
  protected kind: StudyKind = "loads";
  /** The number of modes to find, as the text of the field. */
  protected modeCount = STUDY_START.modes;
  protected meshLevel: MeshLevel = "standard";
  /** The mode shown in the results. */
  protected mode = 0;
  protected motion: ModeMotion = "moving";
  /** The frame request of the moving mode shape, or 0. */
  private anim = 0;
  /** The movie of the modes: the number of modes (panels) and the length in seconds, as the text of the fields. */
  protected movieModes = "";
  protected movieSeconds = "8";
  /** True while a movie of the modes is made. */
  private filming = false;
  /** Why the movie of the modes could not be made, or "". */
  private movieError = "";
  /** The stage of the running study, and the label of the Solve button that shows the stage. */
  private stage = "";
  private stageLabel: HTMLElement | null = null;
  /** The heat study shown with no face in a role of the heat yet. */
  private heatOpen = false;
  /** The text of the fields of the advanced section; empty for the default. */
  protected solverText = noSolverText();
  /** The advanced section shown with all its fields empty. */
  private advancedOpen = false;

  constructor(d: StudyDeps) {
    this.d = d;
  }

  /** Paint the faces of the study (none when the tool is off or the results show). */
  protected abstract paintFaces(): void;
  /** What leaving the tool clears besides the results: the hover, the cursor. */
  protected abstract leave(): void;
  /** The study, made and solved. */
  protected abstract run(): Promise<ShownResult>;
  /** Why the materials do not allow the study yet, or "". */
  protected abstract materialMissing(): string;
  /** The rows of the materials in the panel. */
  protected abstract materialRows(): HTMLElement[];
  /** The box of what is studied, for the exaggeration of the displacement. */
  protected abstract box(): { min: V3; max: V3 } | null;
  /** The largest element when the field is empty, for the placeholder of the field. */
  protected abstract autoSizeText(): string;
  /** The words of the panel that differ between a part and an assembly. */
  protected abstract words: { gravity: string; load: string; held: string; material: string };
  /** Settings before the panel opens. */
  protected prepare(): void {}

  start(): void {
    if (this.active) return;
    this.active = true;
    this.prepare();
    this.paintFaces();
    this.render();
    this.d.onChange();
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.seq++;
    this.running = false;
    this.result = null;
    this.stopMotion();
    this.d.viewer.setStudyMesh(null);
    this.paintFaces();
    this.leave();
    this.render();
    this.d.onChange();
  }

  /** The model changed: faces may be gone, so the faces of the study and the results are dropped. */
  protected dropStudy(): void {
    for (const s of Object.values(this.faces)) s.clear();
    this.result = null;
    this.seq++;
    this.running = false;
    this.stopMotion();
    this.d.viewer.setStudyMesh(null);
  }

  /**
   * Add the face to the set of the role, or take the face out. A face is held or loaded, not both, and takes at most
   * one of the roles of the heat study; probing goes with any role.
   */
  toggleFace(id: K, role: Role = this.role): void {
    const set = this.faces[role];
    if (set.has(id)) set.delete(id);
    else {
      set.add(id);
      if (role === "hold") this.faces.load.delete(id);
      if (role === "load") this.faces.hold.delete(id);
      if (THERMAL.includes(role)) for (const r of THERMAL) if (r !== role) this.faces[r].delete(id);
    }
    this.error = "";
    this.paintFaces();
    this.render();
  }

  protected get mech(): boolean {
    return this.faces.hold.size > 0;
  }
  /** A heat study: faces with a role in the heat, in a study of loads and heat. */
  protected get thermal(): boolean {
    return this.kind === "loads" && (this.faces.temp.size > 0 || this.faces.heat.size > 0 || this.faces.cool.size > 0 || this.coolRest);
  }
  /** The roles of the faces in a study of this kind, in the order of painting (a face in two roles shows the later one). */
  protected paintOrder(): Role[] {
    return this.kind === "modes" ? ["probe", "hold"] : ["probe", "cool", "heat", "temp", "load", "hold"];
  }
  /** The roles of the faces that the study uses. */
  protected usedRoles(): Role[] {
    return this.kind === "modes" ? ["hold", "probe"] : ["hold", "load", "probe", "temp", "heat", "cool"];
  }
  /** The automatic size of the elements is multiplied by this. */
  protected meshFactor(): number {
    return MESH_FACTOR[this.meshLevel];
  }

  /** Why the study cannot run yet, or "". */
  protected missing(): string {
    const { mech, thermal } = this;
    const f = this.faces;
    if (this.kind === "modes") {
      if (!mech) return `Hold faces: the modes are those of ${this.words.load} as held.`;
      const n = num(this.modeCount);
      if (!(Number.isInteger(n) && n >= 1 && n <= MAX_MODES)) return `Ask for 1 to ${MAX_MODES} modes.`;
      return this.materialMissing();
    }
    if (!mech && !thermal) return "Hold faces to find the stress, or give faces a temperature, heat or cooling to find the temperature.";
    if (mech && !f.load.size && !this.gravity && !thermal) return "Load a face, turn gravity on, or add a heat study.";
    if (thermal && !f.temp.size && !f.cool.size && !this.coolRest) return "The heat needs a way out: hold a face at a temperature or cool faces.";
    if (thermal) {
      if (f.temp.size && !Number.isFinite(num(this.tempT))) return "Enter the temperature of the held faces.";
      if (f.heat.size && !Number.isFinite(num(this.power))) return "Enter the heat into the heated faces.";
      if ((f.cool.size || this.coolRest) && !(num(this.filmH) > 0 && Number.isFinite(num(this.air)))) return "Enter the film coefficient and the temperature of the air.";
      if (mech && !Number.isFinite(num(this.ref))) return `Enter the temperature at which ${this.words.held} the shape of the model.`;
    }
    return this.materialMissing();
  }

  /** The gravity of the study, mm/s², or null. */
  protected gravityVector(): V3 | null {
    return this.kind === "loads" && this.mech && this.gravity ? (GRAVITY[this.gravity].map((x) => x * G0) as V3) : null;
  }

  async solve(): Promise<void> {
    if (this.running || this.missing()) return;
    this.running = true;
    this.error = "";
    this.stage = "";
    const my = ++this.seq;
    this.render();
    try {
      const r = await this.run();
      if (my !== this.seq) return;
      this.result = r;
      this.show = r.mech || r.modes ? "displacement" : "temperature";
      this.deformed = true;
      this.mode = 0;
      this.motion = "moving";
      this.paintFaces();
      this.drawResult();
    } catch (err: any) {
      if (my !== this.seq) return;
      let msg = String(err?.message ?? err);
      if (/GB of memory and was stopped/.test(msg)) msg += ". A higher memory limit under Advanced lets a large study finish if the computer has the memory";
      this.error = msg.charAt(0).toUpperCase() + msg.slice(1);
    } finally {
      if (my === this.seq) {
        this.running = false;
        this.render();
      }
    }
  }

  /**
   * The stage of the running study in the label of the Solve button. Only the label changes, so a field being typed in
   * keeps its text and its focus.
   */
  protected progress = (p: StudyProgress): void => {
    if (!this.running) return;
    const words: Record<string, string> = { mesh: "Meshing", join: "Joining the parts", assemble: "Assembling", prepare: "Preparing the solver", heat: "Solving for the temperature", solve: "Solving", modes: "Finding the modes" };
    const word = words[p.stage] ?? "Solving";
    this.stage = p.step !== undefined && p.step > 0 ? `${word}, step ${p.step}` : word;
    if (this.stageLabel) this.stageLabel.textContent = this.stage;
  };

  /** Back from the results to the faces and loads of the study. */
  edit(): void {
    this.result = null;
    this.stopMotion();
    this.d.viewer.setStudyMesh(null);
    this.paintFaces();
    this.render();
  }

  /** The largest motion of a vertex of the display in a mode (the mode shown unless given), mm. */
  private modeMax(mode = this.mode): number {
    const u = this.result?.surface.modes?.[mode];
    let m = 0;
    if (u) for (let v = 0; v < u.length; v += 3) m = Math.max(m, Math.hypot(u[v], u[v + 1], u[v + 2]));
    return m;
  }

  /** The scale at which the largest displacement (or the largest motion of the mode shown) shows as 5% of the size of what is studied. */
  protected exaggeration(mode = this.mode): number {
    const r = this.result;
    const largest = r?.modes ? this.modeMax(mode) : (r?.mech?.maxDisplacement.value ?? 0);
    const b = this.box();
    if (!b || !(largest > 0)) return 1;
    const diag = Math.hypot(...[0, 1, 2].map((k) => b.max[k] - b.min[k]));
    return nice((0.05 * diag) / largest);
  }

  /** The range of the field shown: [low, high]. A mode shape is shown as a share of its largest motion. */
  protected range(): [number, number] {
    const r = this.result!;
    if (r.modes) return [0, 1];
    if (this.show === "temperature" && r.heat) return [r.heat.min.value, r.heat.max.value];
    if (this.show === "stress" && r.mech) return [0, r.mech.maxStress.value];
    return [0, r.mech?.maxDisplacement.value ?? 0];
  }

  /**
   * The boundary of the mesh in color, deformed at the exaggeration; each face gets vertices of its own, so the edges
   * between faces stay sharp. Rigid parts and springs (`plain`) have no stress or temperature and show in gray then.
   * A mode shape is colored by the motion and moves back and forth.
   */
  protected drawResult(): void {
    this.stopMotion();
    const r = this.result;
    if (!r) return;
    const { base, move, colors, indices, k } = this.surfaceOf(this.mode, r.modes ? this.motion !== "made" : this.deformed);
    const pos = Float32Array.from(base, (x, i) => x + move[i]);
    this.d.viewer.setStudyMesh({ positions: pos, indices, colors });
    if (r.modes && k && this.motion === "moving" && !this.filming) this.startMotion(base, move);
  }

  /**
   * The surface of the results as drawn: the positions as made, the motion (the displacement or the mode shape at the
   * exaggeration, zero when not `shaped`), the colors (sRGB) and the triangles. `mode`: the mode of a study of the modes.
   */
  private surfaceOf(mode: number, shaped: boolean): { base: Float32Array; move: Float32Array; colors: Float32Array; indices: Uint32Array; k: number } {
    const r = this.result!;
    const { positions, indices, displacement, stress, temperature, triSurface, plain, modes } = r.surface;
    const u = r.modes ? (modes?.[mode] ?? null) : displacement;
    const k = shaped && u ? this.exaggeration(mode) : 0;
    const top = r.modes ? this.modeMax(mode) : 1;
    const [lo, hi] = this.range();
    const span = hi - lo;
    const value = (v: number) =>
      this.show === "temperature" ? temperature![v] : this.show === "stress" ? stress![v] : u ? Math.hypot(u[v * 3], u[v * 3 + 1], u[v * 3 + 2]) / top : 0;
    const gray: [number, number, number] = [0.72, 0.73, 0.75];
    const key = new Map<number, number>();
    const base: number[] = [];
    const move: number[] = [];
    const col: number[] = [];
    const idx = new Uint32Array(indices.length);
    const nn = positions.length / 3;
    for (let t = 0; t < indices.length; t++) {
      const v = indices[t];
      const kk = triSurface[(t / 3) | 0] * nn + v;
      let at = key.get(kk);
      if (at === undefined) {
        at = base.length / 3;
        key.set(kk, at);
        for (let c = 0; c < 3; c++) {
          base.push(positions[v * 3 + c]);
          move.push(k ? k * u![v * 3 + c] : 0);
        }
        col.push(...(plain?.[v] && this.show !== "displacement" ? gray : rampColor(span > 0 ? (value(v) - lo) / span : 0)));
      }
      idx[t] = at;
    }
    return { base: Float32Array.from(base), move: Float32Array.from(move), colors: Float32Array.from(col), indices: idx, k };
  }

  /**
   * Make a movie of the modes and save it: the lowest `modes` modes, one panel each, swinging at speeds in the ratio of
   * their frequencies, for `seconds` (movie.ts makeModeMovie). The fields of the panel give the values not given.
   * Resolves to the path saved ("" in the browser), or null if no file was saved.
   */
  async movie(o: { modes?: number; seconds?: number } = {}): Promise<string | null> {
    const r = this.result;
    const found = r?.modes?.modes ?? [];
    if (!r || !found.length || !this.d.saveMovie) return null;
    if (this.filming) return null;
    const n = o.modes ?? num(this.movieModes || String(Math.min(found.length, 4)));
    const seconds = o.seconds ?? num(this.movieSeconds);
    const most = Math.min(found.length, MAX_MOVIE_MODES);
    const why = !(Number.isInteger(n) && n >= 1 && n <= most) ? `Give 1 to ${most} modes for the movie.` : !(seconds >= 1 && seconds <= 120) ? "Give a movie length of 1 to 120 seconds." : "";
    this.movieError = why;
    if (why) return this.render(), null;
    const freqs = fmtSet(found.slice(0, n).map((x) => x.frequency), Math.min(...found.map((x) => x.frequency)));
    const surfaces = Array.from({ length: n }, (_, j) => this.surfaceOf(j, true));
    const name = `${this.d.baseName?.() ?? "analysis"}-modes`;
    this.filming = true;
    this.stopMotion();
    try {
      return await this.d.saveMovie(name, Math.max(2, Math.round(seconds * MOVIE_FPS)), (hooks, width) =>
        makeModeMovie(
          this.d.viewer,
          {
            base: surfaces[0].base,
            indices: surfaces[0].indices,
            panels: surfaces.map((sf, j) => ({ move: sf.move, colors: sf.colors, frequency: found[j].frequency, label: `Mode ${j + 1}   ${freqs[j]} Hz` })),
            seconds,
            background: "#ffffff",
            period: MODE_PERIOD / 1000,
          },
          hooks,
          width,
        ),
      );
    } finally {
      this.filming = false;
      if (this.result === r) this.drawResult();
    }
  }

  /** The mode shape moving back and forth: the positions as made plus the motion times a sine. */
  private startMotion(base: Float32Array, move: Float32Array): void {
    const frame = new Float32Array(base.length);
    const t0 = performance.now();
    const step = (now: number) => {
      const s = Math.sin((2 * Math.PI * (now - t0)) / MODE_PERIOD);
      for (let i = 0; i < frame.length; i++) frame[i] = base[i] + s * move[i];
      this.d.viewer.moveStudyMesh(frame);
      this.anim = requestAnimationFrame(step);
    };
    this.anim = requestAnimationFrame(step);
  }

  protected stopMotion(): void {
    if (this.anim) cancelAnimationFrame(this.anim);
    this.anim = 0;
  }

  /** What the tests read. */
  state(): { faces: Record<Role, K[]>; running: boolean; error: string; result: ShownResult | null; missing: string; kind: StudyKind; mode: number; moving: boolean; stage: string } {
    const faces = Object.fromEntries(Object.entries(this.faces).map(([r, s]) => [r, [...(s as Set<K>)]])) as Record<Role, K[]>;
    return { faces, running: this.running, error: this.error, result: this.result, missing: this.missing(), kind: this.kind, mode: this.mode, moving: this.anim !== 0, stage: this.stage };
  }

  /** Settings for the tests and for Claude: the loads, the heat and the element size. */
  set(o: {
    gravity?: Gravity;
    force?: V3;
    size?: number | null;
    ref?: number;
    temperature?: number;
    power?: number;
    film?: number;
    air?: number;
    coolRest?: boolean;
    role?: Role;
    show?: Show;
    kind?: StudyKind;
    modes?: number;
    mesh?: MeshLevel;
    mode?: number;
    motion?: ModeMotion;
    solver?: Partial<Record<SolverField, string | number | null>>;
  }): void {
    if (o.kind) this.setKind(o.kind);
    if (o.solver) for (const [k, v] of Object.entries(o.solver)) this.solverText[k as SolverField] = v === null || v === undefined ? "" : String(v);
    if (o.modes !== undefined) this.modeCount = String(o.modes);
    if (o.mesh) this.meshLevel = o.mesh;
    if (o.gravity !== undefined) this.gravity = o.gravity;
    if (o.force) this.force = o.force.slice() as V3;
    if (o.size !== undefined) this.size = o.size;
    if (o.ref !== undefined) this.ref = String(o.ref);
    if (o.temperature !== undefined) this.tempT = String(o.temperature);
    if (o.power !== undefined) this.power = String(o.power);
    if (o.film !== undefined) this.filmH = String(o.film);
    if (o.air !== undefined) this.air = String(o.air);
    if (o.coolRest !== undefined) this.coolRest = o.coolRest;
    if (o.role) this.role = o.role;
    if (o.show && this.result) {
      this.show = o.show;
      this.drawResult();
    }
    if ((o.mode !== undefined || o.motion) && this.result?.modes) {
      if (o.mode !== undefined) this.mode = Math.max(0, Math.min(this.result.modes.modes.length - 1, o.mode));
      if (o.motion) this.motion = o.motion;
      this.drawResult();
    }
    this.render();
  }

  /** The kind of the study; the faces keep their roles, and a role the kind does not use gives way to holding. */
  protected setKind(kind: StudyKind): void {
    this.kind = kind;
    if (!this.usedRoles().includes(this.role)) this.role = "hold";
    this.error = "";
    this.paintFaces();
  }

  // ---------- panel ----------

  render(): void {
    if (!this.active) {
      this.panel?.remove();
      this.panel = null;
      return;
    }
    if (!this.panel) {
      this.panel = h("div", { id: "fepanel" });
      this.d.host.append(this.panel);
    }
    const head = h("div", { class: "mhead" }, h("span", { class: "mtitle" }, this.result ? "Analysis results" : "Analysis"), h("button", { title: "Leave the analysis (Esc)", onclick: () => this.stop() }, "✕"));
    this.panel.replaceChildren(head, ...(this.result ? this.resultRows() : this.setupRows()));
  }

  protected field(value: string, onchange: (v: string) => void, title: string, width = 56): HTMLInputElement {
    const el = h("input", { class: "fefield", value, title, style: `width: ${width}px` });
    el.addEventListener("change", () => {
      onchange(el.value.trim());
      this.render();
    });
    return el;
  }

  protected line(label: string, ...rest: (HTMLElement | null)[]): HTMLElement {
    return h("div", { class: "mrow" }, h("span", { class: "mlab" }, label), ...rest);
  }

  /** A click on the row of a role of the faces: clicks in the view then pick faces for that role. */
  protected chooseRole(r: Role): void {
    this.role = r;
    this.render();
  }
  /** Whether the row of a role of the faces shows as chosen. */
  protected roleOn(r: Role): boolean {
    return this.role === r;
  }

  /** The heading of a section of the panel, with a link at the right. */
  protected section(title: string, link: HTMLElement | null = null): HTMLElement {
    return h("div", { class: "fesec" }, h("span", {}, title), link);
  }

  /**
   * The row of a role of the faces: the color, the name and the count of the faces. A click on the row makes clicks in
   * the view pick faces for the role; the chosen row says so.
   */
  protected roleRow(r: Role, label: string, title: string): HTMLElement[] {
    const set = this.faces[r];
    const n = set.size;
    const on = this.roleOn(r);
    const clear = n
      ? h("button", { class: "felink", title: "Take these faces out of the study", onclick: (ev: Event) => { ev.stopPropagation(); set.clear(); this.error = ""; this.paintFaces(); this.render(); } }, "clear")
      : null;
    const row = h(
      "div",
      { class: `ferolerow${on ? " on" : ""}`, title, onclick: () => this.chooseRole(r) },
      h("span", { class: "felab" }, h("span", { class: "feswatch", style: `background: ${ROLE_COLOR[r]}` }), label),
      h("span", { class: "fecount" }, n === 1 ? "1 face" : `${n} faces`, clear),
    );
    return on ? [row, h("div", { class: "fehint" }, "Click faces in the view to add or remove.")] : [row];
  }

  /** Notes of a subclass under the choice of the study. */
  protected noticeRows(): HTMLElement[] {
    return [];
  }

  private setupRows(): HTMLElement[] {
    const kinds: [StudyKind, string, string][] = [
      ["loads", "Loads and heat", "The displacement and the stress under loads and gravity, and the temperature under heat"],
      ["modes", "Natural frequencies", "The lowest modes of vibration of the held model, with the shape of each"],
    ];
    const seg = h(
      "div",
      { class: "feseg" },
      ...kinds.map(([k, label, title]) => h("button", { class: this.kind === k ? "on" : "", title, onclick: () => { this.setKind(k); this.render(); } }, label)),
    );
    const rows: HTMLElement[] = [seg, ...this.noticeRows()];
    const f = this.faces;
    const modes = this.kind === "modes";

    rows.push(this.section("Supports"), ...this.roleRow("hold", "Held faces", "Held faces stay fixed"));
    if (!modes) {
      rows.push(this.section("Loads"), ...this.roleRow("load", "Loaded faces", "Loaded faces share the force below, in proportion to their area"));
      if (f.load.size) rows.push(this.line("force, N", h("span", { class: "fexyz" }, ...[0, 1, 2].map((c) => this.field(String(this.force[c]), (v) => { this.force[c] = Number(v) || 0; }, `${"xyz"[c]} component of the force, N`, 44)))));
      const grav = h("select", { class: "fefield", title: this.words.gravity }, ...(["", "-z", "+z", "-x", "+x", "-y", "+y"] as Gravity[]).map((g) => h("option", { value: g, selected: g === this.gravity }, g ? `toward ${g.replace("-", "−")}` : "off")));
      grav.addEventListener("change", () => {
        this.gravity = grav.value as Gravity;
        this.render();
      });
      rows.push(this.line("gravity", grav));
    }
    rows.push(
      this.section("Probes"),
      ...this.roleRow("probe", "Probed faces", modes ? "The results give the motion and the tilt of each probed face in each mode" : "The results give the motion, the tilt and the temperature of each probed face"),
    );
    if (modes) {
      rows.push(this.section("Modes"), this.line("number of modes", this.field(this.modeCount, (v) => (this.modeCount = v), `The number of the lowest modes to find, 1 to ${MAX_MODES}`)));
    } else {
      // The heat study shows when a face has a role in the heat, or on request.
      const shown = this.thermal || this.heatOpen;
      const toggle = this.thermal
        ? null
        : h("button", { class: "felink", title: this.heatOpen ? "Hide the heat study" : "Add the flow of heat to the study", onclick: () => { this.heatOpen = !this.heatOpen; if (!this.heatOpen && THERMAL.includes(this.role)) this.role = "hold"; this.render(); } }, this.heatOpen ? "hide" : "add");
      rows.push(this.section("Heat", toggle));
      if (shown) {
        rows.push(...this.roleRow("temp", "Faces at a temperature", "These faces are held at the temperature below"));
        if (f.temp.size) rows.push(this.line("temperature, °C", this.field(this.tempT, (v) => (this.tempT = v), "The temperature of the held faces, °C")));
        rows.push(...this.roleRow("heat", "Heated faces", "These faces take in the heat below, in proportion to their area"));
        if (f.heat.size) rows.push(this.line("heat, W", this.field(this.power, (v) => (this.power = v), "The heat into the heated faces, W, in proportion to their area")));
        rows.push(...this.roleRow("cool", "Cooled faces", "These faces lose heat to the air below"));
        const rest = h("input", { type: "checkbox", checked: this.coolRest, title: "Cool the faces with no role in the heat study as well" });
        rest.addEventListener("change", () => {
          this.coolRest = rest.checked;
          this.render();
        });
        rows.push(h("label", { class: "mrow fecheck" }, h("span", { class: "mlab" }, "cool all other faces too"), rest));
        if (f.cool.size || this.coolRest) {
          rows.push(this.line("film, W/(m²·K)", this.field(this.filmH, (v) => (this.filmH = v), "The film coefficient: ≈ 5 for still air, 10 to 50 for moving air")));
          rows.push(this.line("air, °C", this.field(this.air, (v) => (this.air = v), "The temperature of the air, °C")));
        }
        if (this.mech && this.thermal) rows.push(this.line("shape as drawn at, °C", this.field(this.ref, (v) => (this.ref = v), `The temperature at which ${this.words.held} the shape of the model; a part grows by the thermal expansion times the rise above this temperature`)));
      }
    }

    rows.push(this.section(this.words.material), ...this.materialRows());
    const level = h(
      "select",
      {
        class: "fefield",
        disabled: this.size !== null,
        title: this.size !== null ? "The largest element below sets the mesh: clear that field to use this menu" : "Twice the automatic size of the elements (coarse), the automatic size, or half (fine). A finer mesh gives more accurate stresses and frequencies and takes longer",
      },
      ...(["coarse", "standard", "fine"] as MeshLevel[]).map((m) => h("option", { value: m, selected: m === this.meshLevel }, m)),
    );
    level.addEventListener("change", () => {
      this.meshLevel = level.value as MeshLevel;
      this.render();
    });
    rows.push(this.section("Mesh"), this.line("element size", level));
    const auto = this.autoSizeText();
    const sizeField = this.field(this.size === null ? "" : String(this.size), (v) => (this.size = Number(v) > 0 ? Number(v) : null), `The largest element of the mesh, mm, in place of the menu above. Empty: ${auto}`);
    if (this.size === null) sizeField.placeholder = "auto";
    rows.push(this.line("largest element, mm", sizeField));
    rows.push(...this.advancedRows());
    const why = this.missing();
    const fix = this.running ? null : this.fixOf(this.error ? "error" : "missing");
    const fixButton = fix ? h("button", { class: "felink", title: fix.title, onclick: () => { fix.run(); this.error = ""; this.render(); } }, fix.label) : null;
    if (this.error && !this.running) rows.push(h("div", { class: "mnote feerror" }, this.error, fixButton && " ", fixButton));
    else if (why) rows.push(h("div", { class: "fenext" }, why, fixButton && " ", fixButton));
    this.stageLabel = this.running ? h("span", { class: "dots" }, this.stage || "Meshing and solving") : null;
    rows.push(h("div", { class: "fefoot" }, h("button", { class: "btn primary", disabled: !!why || this.running, onclick: () => void this.solve() }, this.stageLabel ?? "Solve")));
    return rows;
  }

  /**
   * The advanced section: the tolerances and the most steps of the solvers, the threads and the memory limit. An
   * empty field takes the default, which shows in gray. The section stays open while a field holds a value.
   */
  private advancedRows(): HTMLElement[] {
    const t = this.solverText;
    const changed = SOLVER_FIELDS.some((k) => t[k].trim());
    const link = changed
      ? h("button", { class: "felink", title: "Clear these fields: the solvers take their defaults", onclick: () => { this.solverText = noSolverText(); this.render(); } }, "defaults")
      : h("button", { class: "felink", title: this.advancedOpen ? "Hide the settings of the solvers" : "Show the settings of the solvers", onclick: () => { this.advancedOpen = !this.advancedOpen; this.render(); } }, this.advancedOpen ? "hide" : "show");
    const rows: HTMLElement[] = [this.section("Advanced", link)];
    if (!changed && !this.advancedOpen) return rows;
    const input = (k: SolverField, placeholder: string, title: string) => {
      const el = this.field(t[k], (v) => { t[k] = v; if (/under Advanced/.test(this.error)) this.error = ""; }, title);
      el.placeholder = placeholder;
      return el;
    };
    if (this.kind === "modes") {
      rows.push(this.line("frequency tolerance", input("modesTol", "1e-3", "The eigen-solver stops when the residual of each mode falls to this fraction. Empty: 1e-3, which agrees with 1e-4 to within 1e-5 in frequency and 1% in the tilts of probed faces")));
      rows.push(this.line("most solver steps", input("modesSteps", "400", "The eigen-solver gives up after this many steps. Empty: 400")));
    } else {
      rows.push(this.line("solver tolerance", input("tol", "1e-6", "The solve of loads stops when the residual falls to this fraction of the loads. Smaller is more exact and takes more steps. Empty: 1e-6")));
      rows.push(this.line("most solver steps", input("steps", "2000", "The solve of loads or heat gives up after this many steps. Empty: 2000")));
    }
    rows.push(this.line("threads", input("threads", "all", "The threads of the solvers, 1 to 32. Empty: one for each core of this computer")));
    rows.push(this.line("memory limit, GB", input("memory", "auto", "The study stops if the process takes more memory than this. Empty: a third of the memory of this computer, from 4 to 12 GB. At most 80% of the memory")));
    return rows;
  }

  /** The settings of the solvers from the advanced section; a field that does not hold a fit value is an error. */
  protected solverOptions(): SolverOptions {
    const t = this.solverText;
    const read = (k: SolverField, name: string, ok: (x: number) => boolean, rule: string): number | undefined => {
      const text = t[k].trim();
      if (!text) return undefined;
      const x = Number(text);
      if (!Number.isFinite(x) || !ok(x)) throw new Error(`The ${name} under Advanced must be ${rule}`);
      return x;
    };
    const whole = (lo: number, hi = Infinity) => (x: number) => Number.isInteger(x) && x >= lo && x <= hi;
    const fraction = (x: number) => x > 0 && x < 1;
    const o: SolverOptions = {
      tol: read("tol", "solver tolerance", fraction, "a number between 0 and 1, such as 1e-6"),
      maxSteps: read("steps", "most solver steps", whole(1), "a whole number, 1 or more"),
      modesTol: read("modesTol", "frequency tolerance", fraction, "a number between 0 and 1, such as 1e-3"),
      modesSteps: read("modesSteps", "most solver steps", whole(1), "a whole number, 1 or more"),
      threads: read("threads", "number of threads", whole(1, 32), "a whole number from 1 to 32"),
      memoryGB: read("memory", "memory limit", (x) => x >= 1, "1 GB or more"),
    };
    for (const k of Object.keys(o) as (keyof SolverOptions)[]) if (o[k] === undefined) delete o[k];
    return o;
  }

  /** A one-click remedy for the note under the setup (what is missing, or the error of the last solve), or null. */
  protected fixOf(_note: "missing" | "error"): { label: string; title: string; run: () => void } | null {
    return null;
  }

  /** Rows of the results that only a subclass has, before the mesh and the time. */
  protected extraResultRows(): HTMLElement[] {
    return [];
  }

  /** The rows of a probed face: its motion, its tilt and its turn. */
  private probeRows(name: string, p: ProbeResult): HTMLElement[] {
    const row = (label: string, text: string, title?: string) => h("div", { class: "mrow", title }, h("span", { class: "mlab" }, label), h("span", { class: "mval" }, text));
    const n = p.normal;
    const th = p.rotation;
    const along = th[0] * n[0] + th[1] * n[1] + th[2] * n[2];
    const tilt = Math.hypot(th[0] - along * n[0], th[1] - along * n[1], th[2] - along * n[2]);
    return [
      row(`${name} motion`, `(${fmtSet(p.displacement.map((x) => x * 1000)).join(", ")}) µm`, "The motion of the center of the face, x, y and z"),
      row(`${name} tilt`, `${fmtSet([tilt * ARCSEC])[0]}″`, "The turn of the face about axes in the plane of the face, from the rigid motion that best fits the face; for a curved face, the turn about axes across the mean normal"),
      row(`${name} turn`, `(${fmtSet(th.map((x) => x * ARCSEC)).join(", ")})″`, "The turn about x, y and z"),
    ];
  }

  /**
   * The movie of the modes: how many of the lowest modes it shows, one panel each, and how long it runs; the button
   * makes the movie and saves it (movie()).
   */
  private movieRows(found: number): HTMLElement[] {
    const most = Math.min(found, MAX_MOVIE_MODES);
    const count = this.field(this.movieModes || String(Math.min(found, 4)), (v) => (this.movieModes = v), `The number of the lowest modes in the movie, one panel each, 1 to ${most}`, 40);
    count.dataset.key = "fe-movie-modes";
    const secs = this.field(this.movieSeconds, (v) => (this.movieSeconds = v), "The length of the movie in seconds, 1 to 120", 40);
    secs.dataset.key = "fe-movie-seconds";
    const save = h("button", { class: "btn", "data-key": "fe-movie-save", title: "Make a 4K movie of the shapes of the modes, each moving at a speed in proportion to its frequency, and save it", disabled: this.filming, onclick: () => { this.movieModes = count.value.trim(); this.movieSeconds = secs.value.trim(); void this.movie(); } }, "Save movie…");
    return [
      this.section("Movie"),
      this.line("modes, one panel each", count),
      this.line("length, s", secs),
      ...(this.movieError ? [h("div", { class: "mnote feerror" }, this.movieError)] : []),
      h("div", { class: "fefoot" }, save),
    ];
  }

  /** The results of a study of the modes: the list of modes, the shape of the mode chosen and its probes. */
  private modeRows(): HTMLElement[] {
    const r = this.result!;
    const m = r.modes!;
    const rows: HTMLElement[] = [];
    const row = (label: string, text: string, title?: string) => h("div", { class: "mrow", title }, h("span", { class: "mlab" }, label), h("span", { class: "mval" }, text));
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    const freqs = fmtSet(m.modes.map((x) => x.frequency), Math.min(...m.modes.map((x) => x.frequency)));
    const head = h("tr", {}, h("th", {}, "mode"), h("th", {}, "Hz"), h("th", { title: "The effective mass of the mode along x, as a share of the mass of the model" }, "x"), h("th", {}, "y"), h("th", {}, "z"));
    const body = m.modes.map((x, i) =>
      h(
        "tr",
        { class: i === this.mode ? "on" : "", title: "Show the shape of this mode", onclick: () => this.set({ mode: i }) },
        h("td", {}, String(i + 1)),
        h("td", {}, freqs[i]),
        ...x.share.map((v) => h("td", {}, pct(v))),
      ),
    );
    const sum = [0, 1, 2].map((c) => m.modes.reduce((a, x) => a + x.share[c], 0));
    const foot = h("tr", { class: "fesum", title: "The share of the mass along each axis in the modes found: more modes raise the sum toward 100%" }, h("td", {}, "sum"), h("td", {}), ...sum.map((v) => h("td", {}, pct(v))));
    rows.push(h("table", { class: "femodes" }, head, ...body, foot));
    rows.push(h("div", { class: "mnote" }, "Click a mode to see the shape of the mode."));
    if (!m.converged) rows.push(h("div", { class: "mnote feerror" }, "The eigen-solver stopped before the highest modes met the tolerance: the frequencies of those modes may be off."));
    const k = this.exaggeration();
    const motionSel = h(
      "select",
      { class: "fefield" },
      h("option", { value: "moving", selected: this.motion === "moving" }, `moving ×${k.toLocaleString("en-US")}`),
      h("option", { value: "still", selected: this.motion === "still" }, `at the peak ×${k.toLocaleString("en-US")}`),
      h("option", { value: "made", selected: this.motion === "made" }, "as made"),
    );
    motionSel.addEventListener("change", () => this.set({ motion: motionSel.value as ModeMotion }));
    rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, `shape of mode ${this.mode + 1}`), motionSel));
    rows.push(h("div", { class: "felegend" }, h("div", { class: "febar", style: `background: ${RAMP_CSS}` }), h("div", { class: "feends" }, h("span", {}, "0"), h("span", {}, "largest motion"))));
    const probes = m.modes[this.mode].probes;
    if (probes.length) {
      rows.push(h("div", { class: "mnote" }, "A mode shape has no fixed amplitude, so the motions below are those at a largest motion of 1 µm."));
      probes.forEach((p, i) => rows.push(...this.probeRows(probes.length > 1 ? `probe ${i + 1}` : "probe", p)));
    }
    rows.push(row("mass", `${fmtNum(m.mass, Math.max(0, 3 - Math.floor(Math.log10(m.mass))))} kg`, "The mass that moves: the elastic parts and the rigid parts"));
    rows.push(...this.extraResultRows());
    rows.push(row("mesh", `${r.elements.toLocaleString("en-US")} elements`, `Second-order tetrahedra of at most ${fmtNum(r.size, 3)} mm; ${m.unknowns.toLocaleString("en-US")} unknowns`));
    rows.push(row("time", fmtWall(r.wall), `Meshing and solving; ${m.iterations} steps of the eigen-solver (LOBPCG)`));
    if (this.d.saveMovie) rows.push(...this.movieRows(m.modes.length));
    rows.push(h("div", { class: "fefoot" }, h("button", { class: "btn", onclick: () => this.edit() }, "Back to the setup")));
    return rows;
  }

  private resultRows(): HTMLElement[] {
    const r = this.result!;
    if (r.modes) return this.modeRows();
    const { mech, heat } = r;
    const rows: HTMLElement[] = [];
    const opts: [Show, string][] = [];
    if (mech) opts.push(["displacement", "displacement"], ["stress", "stress (von Mises)"]);
    if (heat) opts.push(["temperature", "temperature"]);
    const showSel = h("select", { class: "fefield" }, ...opts.map(([v, label]) => h("option", { value: v, selected: this.show === v }, label)));
    showSel.addEventListener("change", () => {
      this.show = showSel.value as Show;
      this.drawResult();
      this.render();
    });
    rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "color"), showSel));
    if (mech) {
      const k = this.exaggeration();
      const shapeSel = h("select", { class: "fefield" }, h("option", { value: "1", selected: this.deformed }, `deformed ×${k.toLocaleString("en-US")}`), h("option", { value: "0", selected: !this.deformed }, "as made"));
      shapeSel.addEventListener("change", () => {
        this.deformed = shapeSel.value === "1";
        this.drawResult();
      });
      rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "shape"), shapeSel));
    }
    const [lo, hi] = this.range();
    const ends =
      this.show === "temperature" ? fmtSet([lo, hi], Math.max(hi - lo, 1e-9)).map((s) => `${s} °C`) : this.show === "stress" ? ["0", `${fmtSet([hi])[0]} MPa`] : ["0", fmtSmall(hi)];
    rows.push(h("div", { class: "felegend" }, h("div", { class: "febar", style: `background: ${RAMP_CSS}` }), h("div", { class: "feends" }, h("span", {}, ends[0]), h("span", {}, ends[1]))));
    const row = (label: string, text: string, title?: string) => h("div", { class: "mrow", title }, h("span", { class: "mlab" }, label), h("span", { class: "mval" }, text));
    if (mech) {
      rows.push(row("largest displacement", fmtSmall(mech.maxDisplacement.value)));
      rows.push(row("largest stress", `${fmtSet([mech.maxStress.value])[0]} MPa`, "Von Mises stress, averaged at the nodes. At a sharp inside corner the stress grows as the mesh gets finer."));
    }
    if (heat) {
      const t = fmtSet([heat.min.value, heat.max.value], Math.max(heat.max.value - heat.min.value, 1e-9));
      rows.push(row("temperature", `${t[0]} to ${t[1]} °C`));
    }
    const nprobe = mech?.probes.length ?? heat?.probes.length ?? 0;
    for (let i = 0; i < nprobe; i++) {
      const name = nprobe > 1 ? `probe ${i + 1}` : "probe";
      const p = mech?.probes[i];
      if (p) rows.push(...this.probeRows(name, p));
      if (heat && Number.isFinite(heat.probes[i])) rows.push(row(`${name} temperature`, `${fmtSet([heat.probes[i]], Math.max(heat.max.value - heat.min.value, 1e-9))[0]} °C`, "The mean temperature over the face"));
    }
    if (mech) {
      rows.push(row("load", `${fmtNum(Math.hypot(...mech.load), 4)} N`, `The sum of the forces on ${this.words.load}, gravity included`));
      rows.push(row("held by the supports", `${fmtNum(Math.hypot(...mech.reaction), 4)} N`, "The sum of the forces at the supports, which balances the load"));
    }
    if (heat) {
      const watts = (x: number) => `${fmtSet([x], Math.max(Math.abs(x), heat.heatIn, 1e-9))[0]} W`;
      if (heat.heatIn) rows.push(row("heat in", watts(heat.heatIn)));
      if (heat.heatOutFixed.length) rows.push(row("out at fixed temperature", watts(heat.heatOutFixed.reduce((a, b) => a + b, 0)), "The heat that leaves through the faces held at a temperature; negative if heat enters there"));
      if (heat.heatOutCooled.length) rows.push(row("out to the air", watts(heat.heatOutCooled.reduce((a, b) => a + b, 0))));
    }
    rows.push(...this.extraResultRows());
    const unknowns = (mech?.unknowns ?? 0) + (heat?.unknowns ?? 0);
    const steps = [mech ? `${mech.iterations} steps for the displacement` : "", heat ? `${heat.iterations} for the temperature` : ""].filter(Boolean).join(", ");
    rows.push(row("mesh", `${r.elements.toLocaleString("en-US")} elements`, `Second-order tetrahedra of at most ${fmtNum(r.size, 3)} mm; ${unknowns.toLocaleString("en-US")} unknowns`));
    rows.push(row("time", fmtWall(r.wall), `Meshing and solving; ${steps} of the conjugate gradient method`));
    rows.push(h("div", { class: "fefoot" }, h("button", { class: "btn", onclick: () => this.edit() }, "Back to the setup")));
    return rows;
  }
}

/** The study of the part in view. */
export class AnalyzeTool extends StudyTool<number> {
  protected declare d: AnalyzeDeps;
  protected words = { gravity: "The direction in which gravity pulls, in the axes of the part (with held faces)", load: "the part", held: "the part has", material: "Material" };
  private E = "";
  private nu = "";
  private density = "";
  private k = "";
  private cte = "";
  private materialName = "";

  constructor(d: AnalyzeDeps) {
    super(d);
  }

  protected prepare(): void {
    this.fillMaterial();
  }

  protected leave(): void {
    this.d.viewer.setHover(null);
    this.d.viewer.dom.style.cursor = "";
  }

  /** The material fields from the part's material, unless the user typed values for the same material. */
  private fillMaterial(): void {
    const mat = this.d.material();
    const name = mat?.name ?? "";
    if (name === this.materialName && (this.E || this.density)) return;
    this.materialName = name;
    const cat = MATERIAL_LIBRARY.find((c) => c.materials.some((m) => m.name === name));
    const entry = cat?.materials.find((m) => m.name === name);
    this.E = entry?.modulus ? String(entry.modulus) : "";
    this.nu = String(entry?.poisson ?? (cat ? (POISSON[cat.category] ?? 0.3) : 0.3));
    this.density = mat ? String(mat.density) : "";
    this.k = entry?.conductivity ? String(entry.conductivity) : "";
    this.cte = entry?.cte !== undefined ? String(entry.cte) : "";
  }

  /** The solid was rebuilt: face ids may have changed, so the faces of the study and the results are dropped. */
  onRebuild(): void {
    if (!this.active) return;
    this.dropStudy();
    this.fillMaterial();
    this.paintFaces();
    this.render();
  }

  hover(cx: number, cy: number): void {
    if (this.result) return;
    const p = this.d.viewer.pick(cx, cy, { faces: true });
    const face = p && p.kind === "face" ? p.id : null;
    this.d.viewer.setHover(face === null ? null : { kind: "face", id: face });
    this.d.viewer.dom.style.cursor = face === null ? "" : "pointer";
  }

  async clickAt(cx: number, cy: number): Promise<void> {
    if (this.result || this.running) return;
    const p = this.d.viewer.pick(cx, cy, { faces: true });
    if (!p || p.kind !== "face") return;
    this.toggleFace(p.id);
  }

  protected paintFaces(): void {
    const marks: { id: number; color: string }[] = [];
    for (const r of this.paintOrder()) for (const id of this.faces[r]) marks.push({ id, color: ROLE_COLOR[r] });
    this.d.viewer.setFaceMarks(this.active && !this.result ? marks : []);
  }

  /** The largest element: twice the mean thickness of the solid (2V/A), held between 1/100 and 1/15 of the diagonal of the box, rounded. */
  autoSize(): number {
    return autoSizeOf(this.d.solid());
  }
  protected autoSizeText(): string {
    return `${fmtNum(this.autoSize() * this.meshFactor(), 3)} mm, from the thickness of the part`;
  }

  protected box(): { min: V3; max: V3 } | null {
    return this.d.solid()?.bbox ?? null;
  }

  /** Whether the study needs the density: for gravity, and for the modes. */
  private get needsDensity(): boolean {
    return this.kind === "modes" || (this.mech && !!this.gravity);
  }

  protected materialMissing(): string {
    const { mech, thermal } = this;
    if (mech) {
      if (!(num(this.E) > 0)) return "Enter Young's modulus, or give the part a material that has one.";
      const nu = num(this.nu);
      if (!(nu >= 0 && nu < 0.5)) return "Poisson's ratio lies between 0 and 0.5.";
      if (this.needsDensity && !(num(this.density) > 0)) return `${this.kind === "modes" ? "The modes need" : "Gravity needs"} the density of the material.`;
    }
    if (thermal) {
      if (!(num(this.k) > 0)) return "Enter the thermal conductivity of the material.";
      if (mech && !(num(this.cte) >= 0)) return "Enter the thermal expansion of the material.";
    }
    return "";
  }

  protected materialRows(): HTMLElement[] {
    const rows: HTMLElement[] = [];
    if (this.materialName) rows.push(h("div", { class: "mnote" }, this.materialName));
    const { mech, thermal } = this;
    if (mech) {
      rows.push(this.line("Young's modulus, GPa", this.field(this.E, (v) => (this.E = v), "Young's modulus, GPa")));
      rows.push(this.line("Poisson's ratio", this.field(this.nu, (v) => (this.nu = v), "Poisson's ratio")));
      if (this.needsDensity) rows.push(this.line("density, g/cm³", this.field(this.density, (v) => (this.density = v), `Density, g/cm³: the mass for ${this.kind === "modes" ? "the modes" : "gravity"}`)));
    }
    if (thermal) {
      rows.push(this.line("conductivity, W/(m·K)", this.field(this.k, (v) => (this.k = v), "Thermal conductivity, W/(m·K)")));
      if (mech) rows.push(this.line("expansion, 10⁻⁶/K", this.field(this.cte, (v) => (this.cte = v), "Linear thermal expansion, 10⁻⁶ per kelvin")));
    }
    return rows;
  }

  protected async run(): Promise<ShownResult> {
    const solver = this.solverOptions();
    const f = this.faces;
    const ids = [...new Set(this.usedRoles().flatMap((r) => [...f[r]]))];
    const { brep, places } = await this.d.kernel.feInput(ids);
    const place = new Map(ids.map((id, i) => [id, places[i]]));
    const at = (s: Set<number>) => [...s].map((id) => place.get(id)!);
    const mech = this.mech;
    const thermal = this.thermal;
    const modes = this.kind === "modes";
    const study: FEStudy = {
      brep,
      size: this.size ?? this.autoSize() * this.meshFactor(),
      E: mech ? num(this.E) * 1000 : 0,
      nu: mech ? num(this.nu) : 0,
      density: num(this.density) || 0,
      gravity: this.gravityVector(),
      fixed: mech ? at(f.hold) : [],
      loads: !modes && mech && f.load.size && this.force.some((x) => x !== 0) ? [{ faces: at(f.load), force: this.force.slice() as V3 }] : [],
      probes: [...f.probe].map((id) => [place.get(id)!]),
      modes: modes ? num(this.modeCount) : undefined,
      solver,
      heat: thermal
        ? {
            conductivity: num(this.k),
            expansion: num(this.cte) || 0,
            ref: num(this.ref) || 0,
            temps: f.temp.size ? [{ faces: at(f.temp), T: num(this.tempT) }] : [],
            heats: f.heat.size ? [{ faces: at(f.heat), power: num(this.power) }] : [],
            cools: f.cool.size ? [{ faces: at(f.cool), h: num(this.filmH), T: num(this.air) }] : [],
            coolRest: this.coolRest ? { h: num(this.filmH), T: num(this.air) } : null,
          }
        : null,
    };
    const t0 = performance.now();
    const r = await this.d.kernel.feSolve(study, this.progress);
    return { ...r, wall: performance.now() - t0 };
  }

  /** Settings for the tests and for Claude: also the material values. */
  set(o: Parameters<StudyTool<number>["set"]>[0] & { E?: number; nu?: number; density?: number; conductivity?: number; expansion?: number }): void {
    if (o.E !== undefined) this.E = String(o.E);
    if (o.nu !== undefined) this.nu = String(o.nu);
    if (o.density !== undefined) this.density = String(o.density);
    if (o.conductivity !== undefined) this.k = String(o.conductivity);
    if (o.expansion !== undefined) this.cte = String(o.expansion);
    super.set(o);
  }
}

/** The largest element for a solid: twice the mean thickness (2V/A), held between 1/100 and 1/15 of the diagonal of the box, rounded. */
export function autoSizeOf(s: { volume: number; area: number; bbox: { min: V3; max: V3 } | null } | null): number {
  if (!s || !s.bbox || !(s.volume > 0) || !(s.area > 0)) return 10;
  const diag = Math.hypot(...[0, 1, 2].map((k) => s.bbox!.max[k] - s.bbox!.min[k]));
  const thick = (2 * s.volume) / s.area;
  return nice(Math.min(diag / 15, Math.max(diag / 100, 2 * thick)));
}
