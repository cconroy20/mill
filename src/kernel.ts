// Main-thread client for the engine worker.
import type { AsmStudy, AsmStudyResult, FEStudy, StudyProgress, StudyResult } from "./fekernel.ts";
import type { FaceMeta } from "./engine.ts";
import type { RecognizedHole } from "./recognized.ts";
import type { Clearance, Overlap, SplitStep } from "./asmkernel.ts";
import type { Quat } from "./assembly.ts";

/** A placed part as the worker needs it: which built part, and where. */
export interface PlacedRef {
  id: string;
  name: string;
  key: string;
  pos: [number, number, number];
  quat: [number, number, number, number];
  color?: string;
  /** On a drawing of an assembly: the line of the parts list that holds the placement (the part, or a sub-assembly). */
  item?: string;
  /** On a drawing of an assembly: hardware, which the limit on the parts of a drawing does not count. */
  hardware?: boolean;
  /** On a drawing of an assembly: a part a section leaves whole where its center line lies along the cutting plane (a screw, a pin, a shaft). */
  whole?: boolean;
  /** On a drawing of an assembly: how far the exploded view moves the placement from its place, mm. */
  off?: [number, number, number];
}

/**
 * A part drawn on sheets of its own after the sheets of an assembly: which built part (as given to buildPart), the
 * words of its title block and callouts, and the settings of its drawing.
 */
export interface PartSheetRef {
  key: string;
  meta: PartMeta;
  settings?: Partial<DrawingSettings>;
  /** How the drawing turns the part from its own frame, about the origin (drawturn.ts); absent for the part's own frame. */
  turn?: Quat;
}
import type { BuildResult } from "./engine.ts";
import type { MeasureReply, Ref } from "./measure.ts";
import type { Feature, Profile } from "./model.ts";
import type { CheckResult, PartMeta, Sheet } from "./drawing.ts";
import type { DrawingSettings } from "./model.ts";
import type { FlatPattern } from "./sheetmetal.ts";
import type { FeatureImport } from "./sldprt/features.ts";
import type { PrintBuild } from "./printbuild.ts";
import type { FitCut, PrintChange } from "./printmods.ts";

/** The changes a build for a 3D print made, and the places it left as drawn, in words. */
export interface PrintReport {
  changes: PrintChange[];
  skipped: PrintChange[];
}

/** Where the requests go: the native kernel of the desktop app, or the WebAssembly kernel in a web worker. */
interface Link {
  post(msg: unknown): void;
  native: boolean;
}

/** A request that has waited this long, in milliseconds, is shown as a task under way (Kernel.onBusy). */
export const BUSY_AFTER_MS = 1000;

/** The words for the task of a request; the start of the kernel has a word of its own. */
const BUSY_TASKS: Record<string, string> = {
  rebuild: "Building",
  buildPart: "Building",
  asmOverlaps: "Checking for overlaps",
  asmClearances: "Measuring the clearances",
  asmSTEP: "Writing the STEP file",
  exportSTEP: "Writing the STEP file",
  asmIGES: "Writing the IGES file",
  exportIGES: "Writing the IGES file",
  igesToSTEP: "Reading the IGES file",
  splitSTEP: "Reading the STEP file",
  splitSTEPFile: "Reading the STEP file",
  exportSTL: "Writing the STL file",
  printPart: "Preparing the print",
  modelMeshes: "Meshing the scaled model",
  asmSheet: "Laying out the drawing",
  asmPartSheet: "Laying out the drawing",
  asmPartCheck: "Checking the drawing",
  drawingSheet: "Laying out the drawing",
  asmDrawing: "Writing the drawing",
  drawingDXF: "Writing the drawing",
  drawingPDF: "Writing the drawing",
  drawingCheck: "Checking the drawing",
  recognizeHoles: "Finding the holes",
  measure: "Measuring",
  asmMeasure: "Measuring",
  flatPattern: "Unfolding the part",
  flatResult: "Unfolding the part",
  flatDXF: "Writing the flat pattern",
  sheetCheck: "Checking the sheet metal",
  dxfFace: "Projecting the part",
  dxfSketch: "Projecting the part",
  dxfProjection: "Projecting the part",
};
const busyTask = (type: string): string | null => (type === "init" ? null : (BUSY_TASKS[type] ?? "Working"));

export class Kernel {
  private link: Promise<Link>;
  /** Helper kernels of the desktop app: the parts of an assembly are built on them side by side. */
  private helpers: Link[] = [];
  /** Which helper builds which part, and how many requests each helper has in hand. */
  private home = new Map<string, number>();
  private load: number[] = [];
  /** How many parts of an assembly can be built at one time. */
  get lanes(): number {
    return Math.max(1, this.helpers.length);
  }
  /** True once the native kernel is known to be in use. */
  native = false;
  /** Why the native kernel of the desktop app is not in use, if it was offered and failed (shown in the status line and by the tests). */
  nativeProblem = "";
  private seq = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  /** The requests not yet answered: what each asks for and when it was sent. */
  private running = new Map<number, { type: string; t: number }>();
  private busyTimer: ReturnType<typeof setInterval> | null = null;
  private busyTask: string | null = null;
  /**
   * Told the task of the oldest request once the request has waited over BUSY_AFTER_MS, and null once no request has.
   * The app shows the task, so that a long wait does not look like a program that has stopped.
   */
  onBusy: ((task: string | null) => void) | null = null;
  // Rebuild requests are coalesced: while one runs, only the most recent waits.
  private busy = false;
  private queued: { features: Feature[]; upTo?: number; light: boolean; resolve: (r: BuildResult | null) => void } | null = null;
  /**
   * Told when the kernel fails in a way that no request reports: the kernel stopped, or a rebuild failed outright
   * (a rebuild that fails gives no result, and the part on screen would just stay as it was). The app shows the message.
   */
  onTrouble: ((message: string) => void) | null = null;
  /** How many times the WebAssembly worker was started again; a worker that cannot even start is not started forever. */
  private restarts = 0;

  constructor() {
    this.link = this.connect();
  }

  private settle = (data: any): void => {
    const { id, ok, result, error, loose } = data;
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    this.running.delete(id);
    this.checkBusy();
    if (ok) p.resolve(result);
    else p.reject(Object.assign(new Error(error), loose ? { loose } : {}));
  };

  private useWorker(): Link {
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (ev) => this.settle(ev.data);
    // A worker that stops (out of memory, or a reply that cannot be sent) would leave its requests waiting for ever.
    let failed = false;
    const fail = (why: string) => {
      if (failed) return;
      failed = true;
      worker.terminate();
      this.lost(why, () => Promise.resolve(++this.restarts <= 3 ? this.useWorker() : this.deadLink(why)));
    };
    worker.onerror = (ev) => {
      ev.preventDefault();
      fail(ev.message || "the kernel worker stopped");
    };
    worker.onmessageerror = () => fail("a reply of the kernel could not be read");
    return { post: (msg) => worker.postMessage(msg), native: false };
  }

  /** A kernel that cannot be started: each request fails at once with the reason. */
  private deadLink(why: string): Link {
    return { post: (msg: any) => queueMicrotask(() => this.settle({ id: msg.id, ok: false, error: `The geometry kernel cannot run: ${why}` })), native: false };
  }

  /** The kernel stopped: the requests in hand fail, and the requests from now on go to the kernel that `next` gives. */
  private lost(why: string, next: () => Promise<Link>): void {
    const err = Object.assign(new Error(`The geometry kernel stopped: ${why}`), { stopped: true });
    const waiting = [...this.pending.values()];
    this.pending.clear();
    this.running.clear();
    this.checkBusy();
    this.helpers = [];
    this.home.clear();
    this.load = [];
    this.link = next();
    for (const p of waiting) p.reject(err);
    this.onTrouble?.(`The geometry kernel stopped: ${why}. A new kernel is starting, and the next change builds the part again`);
  }

  /**
   * The desktop app offers the native kernel through a message port. The port is tried with one request; with
   * no desktop app, no native kernel, or a kernel that does not answer, the WebAssembly worker is used.
   */
  private connect(): Promise<Link> {
    const bridge = (window as any).millNative as { kernelConnect?: () => void } | undefined;
    if (!bridge?.kernelConnect) return Promise.resolve(this.useWorker());
    return new Promise<Link>((resolve) => {
      let done = false;
      const fallback = (why = "") => {
        if (done) return;
        done = true;
        this.nativeProblem = why;
        resolve(this.useWorker());
      };
      // A first start can be slow (a cold disk, a slow test machine); a kernel that stops tells at once (below).
      const timer = setTimeout(() => fallback("the native kernel did not answer in 30 seconds"), 30000);
      // The kernel process stopped before an answer (a library that fails as it loads, for one).
      // After the kernel has answered, a stop means a new kernel process, asked for in the same way. A helper that
      // stops before then leaves the main kernel to answer.
      const onExit = (ev: MessageEvent) => {
        if (!ev.data?.millKernelExit || (ev.data.helper && !done)) return;
        window.removeEventListener("message", onExit);
        clearTimeout(timer);
        const why = String(ev.data.why ?? "the kernel process stopped");
        if (done && this.native) {
          this.native = false;
          this.lost(why, () => this.connect());
        }
        else fallback(why);
      };
      window.addEventListener("message", onExit);
      const onPort = (ev: MessageEvent) => {
        if (!ev.data?.millKernel) return;
        window.removeEventListener("message", onPort);
        const port = ev.ports[0];
        if (!ev.data.native || !port) {
          clearTimeout(timer);
          return fallback();
        }
        // One request proves the kernel loaded; the answer to that request is not passed on.
        port.onmessage = (m) => {
          if (m.data?.id !== 0) return;
          clearTimeout(timer);
          if (done) return;
          if (!m.data.ok) return fallback(String(m.data.error ?? "the native kernel could not be loaded"));
          done = true;
          port.onmessage = (q) => this.settle(q.data);
          this.native = true;
          this.load = [...ev.ports].slice(1).map(() => 0);
          this.helpers = [...ev.ports].slice(1).map((hp) => {
            hp.onmessage = (q) => this.settle(q.data);
            return { post: (msg: unknown) => hp.postMessage(msg), native: true };
          });
          resolve({ post: (msg) => port.postMessage(msg), native: true });
        };
        port.postMessage({ id: 0, type: "init" });
      };
      window.addEventListener("message", onPort);
      bridge.kernelConnect!();
    });
  }

  /** `lane` picks a helper kernel (by any number); without one the request goes to the main kernel. */
  private call<T>(type: string, payload?: any, lane?: number): Promise<T> {
    const id = ++this.seq;
    this.running.set(id, { type, t: performance.now() });
    this.busyTimer ??= setInterval(() => this.checkBusy(), 250);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      void this.link.then((l) => (lane !== undefined && this.helpers.length ? this.helpers[lane % this.helpers.length] : l).post({ id, type, payload }));
    });
  }

  /** Tell the app when the oldest request has waited long enough to be worth a word, and when no request has. */
  private checkBusy(): void {
    let oldest: { type: string; t: number } | null = null;
    for (const r of this.running.values()) if (!oldest || r.t < oldest.t) oldest = r;
    const task = oldest && performance.now() - oldest.t > BUSY_AFTER_MS ? busyTask(oldest.type) : null;
    if (task !== this.busyTask) {
      this.busyTask = task;
      this.onBusy?.(task);
    }
    if (!this.running.size && this.busyTimer) {
      clearInterval(this.busyTimer);
      this.busyTimer = null;
    }
  }

  init(): Promise<boolean> {
    return this.call("init");
  }

  /**
   * Resolves with the build result, or null if a newer request replaced this one. A `light` build has the lighter mesh
   * of a part among many: enough to look at the part, not to show the part in the part tools.
   */
  rebuild(features: Feature[], upTo?: number, light = false): Promise<BuildResult | null> {
    return new Promise((resolve) => {
      if (this.busy) {
        this.queued?.resolve(null);
        this.queued = { features, upTo, light, resolve };
        return;
      }
      this.run(features, upTo, light, resolve);
    });
  }

  private run(features: Feature[], upTo: number | undefined, light: boolean, resolve: (r: BuildResult | null) => void): void {
    this.busy = true;
    this.call<BuildResult>("rebuild", { features, upTo, light })
      .then(resolve, (err) => {
        console.error(err);
        // A stopped kernel has said so already.
        if (!err?.stopped) this.onTrouble?.(`The part could not be built: ${err?.message ?? err}`);
        resolve(null);
      })
      .finally(() => {
        this.busy = false;
        const q = this.queued;
        this.queued = null;
        if (q) this.run(q.features, q.upTo, q.light, q.resolve);
      });
  }

  /** Build one part of an assembly. Each key has its own build cache in the worker, apart from the part being edited. */
  buildPart(key: string, features: Feature[]): Promise<BuildResult> {
    if (!this.helpers.length) return this.call("buildPart", { key, features });
    // A part goes to the helper with the least to do when the part is first built, and to that same helper
    // afterwards, which keeps the build cache of the part. (A fixed share-out by name left most helpers idle
    // behind one that was busy with a large part.)
    let lane = this.home.get(key);
    if (lane === undefined) {
      lane = 0;
      for (let k = 1; k < this.helpers.length; k++) if (this.load[k] < this.load[lane]) lane = k;
      this.home.set(key, lane);
    }
    const at = lane;
    this.load[at]++;
    return this.call<BuildResult>("buildPart", { key, features }, at).finally(() => this.load[at]--);
  }
  /** Build the solid of a part in the main kernel, where whole assemblies are checked, exported and drawn. The result has no mesh. */
  buildPartMain(key: string, features: Feature[]): Promise<BuildResult> {
    return this.call("buildPart", { key, features, body: true });
  }
  /** Pairs of placed parts that share volume. `key` names the part as given to buildPart. */
  asmOverlaps(items: PlacedRef[]): Promise<Overlap[]> {
    return this.call("asmOverlaps", { items });
  }
  /** Pairs of placed parts closer than `limit` mm that do not touch, closest first. */
  asmClearances(items: PlacedRef[], limit: number): Promise<Clearance[]> {
    return this.call("asmClearances", { items, limit });
  }
  /** One STEP file with every placed part in its place. */
  asmSTEP(items: PlacedRef[]): Promise<ArrayBuffer> {
    return this.call("asmSTEP", { items });
  }
  /** One IGES file with every placed part in its place (native kernel only). */
  asmIGES(items: PlacedRef[]): Promise<ArrayBuffer> {
    return this.call("asmIGES", { items });
  }
  /** An IGES file as STEP text (native kernel only). */
  igesToSTEP(text: string): Promise<string> {
    return this.call("igesToSTEP", { text });
  }
  /**
   * A drawing of the whole assembly (the views, overall sizes, parts list and balloons), as a PDF file or as DXF text,
   * followed by the drawing of each part of `parts`.
   */
  asmDrawing(items: PlacedRef[], meta: PartMeta, format: "pdf" | "dxf", settings?: Partial<DrawingSettings>, parts: PartSheetRef[] = []): Promise<ArrayBuffer | string> {
    return this.call("asmDrawing", { items, meta, format, settings, parts });
  }
  /** The drawing of one part of an assembly, as the drawing of the assembly carries it after its own sheets. */
  asmPartSheet(part: PartSheetRef): Promise<Sheet> {
    return this.call("asmPartSheet", { part });
  }
  /** What the drawing of one part of an assembly does not call out (as drawingCheck for the part of the part tools). */
  asmPartCheck(part: PartSheetRef): Promise<CheckResult> {
    return this.call("asmPartCheck", { part });
  }
  /** The sheet of a drawing of the whole assembly, for the preview of the drawing dialog. */
  asmSheet(items: PlacedRef[], meta: PartMeta, settings?: Partial<DrawingSettings>): Promise<Sheet> {
    return this.call("asmSheet", { items, meta, settings });
  }
  /** The solids of a STEP file, each as its own STEP text. */
  splitSTEP(text: string): Promise<SplitStep> {
    return this.call("splitSTEP", { text });
  }
  /** As splitSTEP, for a STEP file that the kernel reads from disk (desktop app only). The solids go to the geometry cache. */
  splitSTEPFile(path: string, legacy = false): Promise<SplitStep & { key: string }> {
    return this.call("splitSTEPFile", { path, legacy });
  }
  /** Free the build caches of the listed assembly parts (an assembly was closed; the parts of other open assemblies stay). */
  forgetParts(keys: string[]): Promise<boolean> {
    for (const key of keys) this.home.delete(key);
    for (let k = 0; k < this.helpers.length; k++) void this.call("forgetParts", { keys }, k);
    return this.call("forgetParts", { keys });
  }
  /** Free the build caches of assembly parts other than the listed ones. */
  dropParts(keep: string[]): Promise<boolean> {
    for (const key of [...this.home.keys()]) if (!keep.includes(key)) this.home.delete(key);
    for (let k = 0; k < this.helpers.length; k++) void this.call("dropParts", { keep }, k);
    return this.call("dropParts", { keep });
  }

  /** Round holes in the solid as last built, found from its geometry. */
  recognizeHoles(): Promise<RecognizedHole[]> {
    return this.call("recognizeHoles");
  }
  /**
   * A SolidWorks part read as Mill features, and how well the features rebuild the solid stored in the file. The
   * reading runs on a kernel of its own (once).
   */
  async sldprtFeatures(bytes: Uint8Array): Promise<FeatureImport> {
    await this.link;
    // A reading takes up to about three minutes on the native kernel for the hardest parts seen so far, and a few
    // times longer on the WebAssembly kernel. A kernel that runs on far past that is stuck (a boolean on spline
    // walls can stall in OpenCASCADE): the job is stopped, and the part opens as a solid.
    return this.once("sldprtFeatures", { bytes }, this.onceLimit ?? (this.native ? 6 : 20) * 60000, this.onceMemory);
  }

  /** The time limit of a job on a kernel of its own, in milliseconds, in place of the job's own (for the tests). */
  onceLimit: number | undefined;
  /**
   * A lower memory limit (GB) for the process of one job, for the desktop test. The app sets its own limit, from the
   * memory of the machine; an analysis may ask for its own (SolverOptions.memoryGB).
   */
  onceMemory: number | undefined;

  /**
   * One request on a kernel that ends with the request: a native kernel process of its own in the desktop app, else
   * the WebAssembly kernel in a worker of its own. A long job (reading a SolidWorks part can take minutes and
   * gigabytes) then leaves the kernel of the part in view free while it runs, and the memory of the job goes back
   * to the system when it ends. A kernel never hands memory back on its own.
   */
  private once<T>(type: string, payload: any, limit: number, memoryGB?: number, onProgress?: (p: StudyProgress) => void): Promise<T> {
    const bridge = (window as any).millNative as { kernelOnce?: (tag: number, memoryGB?: number) => void; kernelOnceStop?: (tag: number) => void } | undefined;
    const msg = { id: 1, type, payload };
    const late = () => new Error(`the kernel took longer than ${Math.round(limit / 60000) || 1} minute${limit > 90000 ? "s" : ""} and was stopped`);
    if (!this.native || !bridge?.kernelOnce) {
      const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          worker.terminate();
          reject(late());
        }, limit);
        worker.onmessage = (ev) => {
          if (ev.data?.progress) return onProgress?.(ev.data.progress);
          clearTimeout(timer);
          worker.terminate();
          if (ev.data?.ok) resolve(ev.data.result);
          else reject(Object.assign(new Error(ev.data?.error ?? "the kernel gave no answer"), ev.data?.loose ? { loose: ev.data.loose } : {}));
        };
        worker.onerror = (ev) => {
          clearTimeout(timer);
          worker.terminate();
          reject(new Error(ev.message || "the kernel worker stopped"));
        };
        worker.postMessage(msg);
      });
    }
    const tag = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      let port: MessagePort | null = null;
      // A process stuck inside the kernel never sees its port close: the desktop app ends the process.
      const timer = setTimeout(() => {
        end();
        bridge.kernelOnceStop?.(tag);
        reject(late());
      }, limit);
      const end = () => {
        clearTimeout(timer);
        window.removeEventListener("message", onWindow);
        port?.close();
      };
      const onWindow = (ev: MessageEvent) => {
        const d = ev.data;
        if (d?.tag !== tag) return;
        if (d.millKernelOnceExit) {
          end();
          reject(new Error(d.memory ? `the kernel used more than ${+d.memory.toFixed(2)} GB of memory and was stopped` : `the kernel process stopped (exit code ${d.code})`));
        } else if (d.millKernelOnce) {
          port = ev.ports[0] ?? null;
          if (!d.native || !port) {
            end();
            return reject(new Error("no kernel process could be started"));
          }
          port.onmessage = (m) => {
            if (m.data?.progress) return onProgress?.(m.data.progress);
            end();
            if (m.data?.ok) resolve(m.data.result);
            else reject(Object.assign(new Error(m.data?.error ?? "the kernel gave no answer"), m.data?.loose ? { loose: m.data.loose } : {}));
          };
          port.postMessage(msg);
        }
      };
      window.addEventListener("message", onWindow);
      bridge.kernelOnce!(tag, memoryGB);
    });
  }
  measure(refs: Ref[]): Promise<MeasureReply> {
    return this.call("measure", { refs });
  }
  /** Measure faces, edges and corners of placed parts of an assembly: each with the key of its part and its place. */
  asmMeasure(items: { key: string; pos: [number, number, number]; quat: [number, number, number, number]; ref: Ref }[]): Promise<MeasureReply> {
    return this.call("asmMeasure", { items });
  }
  /** The solid as last built, as a BREP file, and the place of each face id in its list of faces (fekernel.ts). */
  feInput(faceIds: number[]): Promise<{ brep: string; places: number[] }> {
    return this.call("feInput", { faceIds });
  }
  /**
   * A finite-element study (fekernel.ts) on a kernel of its own: gmsh meshes the solid and the solution follows. The
   * kernel of the part in view stays free while the study runs, and the memory of the study goes back to the system.
   */
  async feSolve(study: FEStudy, onProgress?: (p: StudyProgress) => void): Promise<StudyResult> {
    await this.link;
    return this.once("feSolve", study, this.onceLimit ?? 30 * 60000, this.onceMemory ?? study.solver?.memoryGB, onProgress);
  }
  /**
   * The solids of the parts of an assembly study as BREP files, and the place of each picked face in its solid's
   * list of faces (fekernel.ts). The parts must have been built with their solids (buildPartMain).
   */
  feAsmInput(parts: { key: string; name: string; faces: Pick<FaceMeta, "type" | "c" | "n" | "area" | "axis">[] }[]): Promise<{ key: string; brep: string; places: number[] }[]> {
    return this.call("feAsmInput", { parts });
  }
  /** A finite-element study of an assembly (fekernel.ts), on a kernel of its own as feSolve. */
  async feAsmSolve(study: AsmStudy, onProgress?: (p: StudyProgress) => void): Promise<AsmStudyResult> {
    await this.link;
    return this.once("feAsmSolve", study, this.onceLimit ?? 60 * 60000, this.onceMemory ?? study.solver?.memoryGB, onProgress);
  }
  exportSTEP(): Promise<ArrayBuffer> {
    return this.call("exportSTEP");
  }
  exportIGES(): Promise<ArrayBuffer> {
    return this.call("exportIGES");
  }
  exportSTL(): Promise<ArrayBuffer> {
    return this.call("exportSTL");
  }
  /**
   * The part built for a 3D print, with the changes for the print (printbuild.ts) and the changes made, in words. With
   * `preview` the build as shown on screen (faces, edges, display mesh); otherwise the fine mesh of the print, with the
   * round fits of `fits` loosened.
   */
  printPart(features: Feature[], print: PrintBuild, opts: { preview: true }): Promise<{ result: BuildResult; plan: PrintReport }>;
  printPart(features: Feature[], print: PrintBuild, opts?: { preview?: false; fits?: FitCut[] }): Promise<{ mesh: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }; plan: PrintReport }>;
  printPart(features: Feature[], print: PrintBuild, opts: { preview?: boolean; fits?: FitCut[] } = {}): Promise<any> {
    return this.call("printPart", { features, print, preview: !!opts.preview, fits: opts.fits ?? [] });
  }
  /**
   * The solids of parts of an assembly meshed for a scaled model, each at its chord `tolerance` (mm), with facets
   * at most `angle` (radians) apart. `key` names the part as given to buildPart; null where a part has no solid. With
   * helper kernels, each part is meshed by the helper that built the part and holds its solid, the helpers side by side.
   */
  async modelMeshes(parts: { key: string; features: Feature[]; tolerance: number }[], angle: number): Promise<({ key: string; positions: Float32Array; indices: Uint32Array } | null)[]> {
    type Got = ({ key: string; positions: Float32Array; indices: Uint32Array } | null)[];
    if (!this.helpers.length) return this.call<Got>("modelMeshes", { parts, angle });
    // A part no helper has built goes to the helper with the least to do.
    const byLane = new Map<number, number[]>();
    parts.forEach((p, k) => {
      let lane = this.home.get(p.key);
      if (lane === undefined) {
        lane = 0;
        for (let h = 1; h < this.helpers.length; h++) if (this.load[h] < this.load[lane]) lane = h;
      }
      (byLane.get(lane) ?? byLane.set(lane, []).get(lane)!).push(k);
    });
    const out: Got = parts.map(() => null);
    await Promise.all(
      [...byLane].map(async ([lane, ks]) => {
        this.load[lane]++;
        try {
          const got = await this.call<Got>("modelMeshes", { parts: ks.map((k) => parts[k]), angle }, lane);
          ks.forEach((k, j) => (out[k] = got[j]));
        } finally {
          this.load[lane]--;
        }
      }),
    );
    return out;
  }
  dxfFace(faceId: number): Promise<string> {
    return this.call("dxfFace", { faceId });
  }
  dxfSketch(profiles: Profile[]): Promise<string> {
    return this.call("dxfSketch", { profiles });
  }
  dxfProjection(view: string): Promise<string> {
    return this.call("dxfProjection", { view });
  }
  /** The sheet metal part laid flat: outline, bend lines and notes. */
  flatPattern(): Promise<FlatPattern> {
    return this.call("flatPattern");
  }
  /** The messages of the sheet metal check. */
  sheetCheck(material?: string): Promise<string[]> {
    return this.call("sheetCheck", { material });
  }
  /** The sheet metal part laid flat as a solid, for the 3D view. */
  flatResult(): Promise<BuildResult> {
    return this.call("flatResult");
  }
  flatDXF(): Promise<string> {
    return this.call("flatDXF");
  }
  drawingSheet(meta: PartMeta, settings?: Partial<DrawingSettings>): Promise<Sheet> {
    return this.call("drawingSheet", { meta, settings });
  }
  /** What the part drawing does not call out, with the changes that would (drawing.ts drawingCheck). */
  drawingCheck(meta: PartMeta, settings?: Partial<DrawingSettings>): Promise<CheckResult> {
    return this.call("drawingCheck", { meta, settings });
  }
  drawingDXF(meta: PartMeta, settings?: Partial<DrawingSettings>): Promise<string> {
    return this.call("drawingDXF", { meta, settings });
  }
  drawingPDF(meta: PartMeta, settings?: Partial<DrawingSettings>): Promise<ArrayBuffer> {
    return this.call("drawingPDF", { meta, settings });
  }
}
