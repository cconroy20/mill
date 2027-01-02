// The requests the geometry kernel answers, whichever kernel is behind them: the WebAssembly kernel in a web
// worker (worker.ts) or the native kernel in a process of its own (nativehost.ts).
import { Engine, forgetSharedImports, readRef, tessellate } from "./engine.ts";
import type { BuildResult } from "./engine.ts";
import { buildForPrint } from "./printbuild.ts";
import type { PrintBuild } from "./printbuild.ts";
import type { V3 } from "./model.ts";
import { K } from "./kernel/index.ts";
import { measurePlacedRefs, measureRefs } from "./measurekernel.ts";
import { assemblyIGES, assemblySheet, assemblySTEP, clearances, igesToSTEP, overlaps, splitSTEP } from "./asmkernel.ts";
import type { PlacedBody } from "./asmkernel.ts";
import { faceToDXF, sketchToDXF, projectionToDXF, writeDXF } from "./dxf.ts";
import { drawingCheck, drawingSheet, sheetsOf, sheetsToDXF, sheetsToPDF, sheetToDXF, sheetToPDF } from "./drawing.ts";
import type { PartMeta, Sheet } from "./drawing.ts";
import type { PartSheetRef } from "./kernel.ts";
import { inventoryOf } from "./drawcheck.ts";
import type { TextMark } from "./drawcheck.ts";
import { quatTurn, turnText } from "./drawturn.ts";
import type { Quat } from "./assembly.ts";
import { pointInMesh, recognizeHoles } from "./recognize.ts";
import { importFeatures } from "./sldprt/features.ts";
import { feAsmInput, feAsmSolve, feInput, feSolve } from "./fekernel.ts";
import type { StudyProgress } from "./fekernel.ts";
import type { Mesher } from "./fekernel.ts";

let engine: Engine | null = null;
/** The engine that builds a part again for a 3D print, with the changes for the print (printbuild.ts). */
let printEngine: Engine | null = null;
// One engine per part of an assembly, by part id, so that each part keeps its own build cache. Oldest go first.
const partEngines = new Map<string, Engine>();
// The WebAssembly kernel has 4 GB in all; the native kernel has the memory of the machine.
const maxPartEngines = (): number => (K.native ? 20000 : 400);

/** The engine that holds the part `key`, made if there is none, as the most recently used; the oldest beyond the limit are let go. */
function holdPart(key: string): Engine {
  let pe = partEngines.get(key);
  if (pe) partEngines.delete(key);
  else pe = new Engine();
  partEngines.set(key, pe); // most recently used last
  while (partEngines.size > maxPartEngines()) {
    const [oldest, old] = partEngines.entries().next().value!;
    old.dispose();
    partEngines.delete(oldest);
    forgetTurned(oldest);
  }
  return pe;
}

/** What the drawing of the part built last must call out; kept with the solid, so the holes are found once. */
function partInventory() {
  const eng = engine;
  if (!eng?.shownBody) return undefined;
  return inventoryOf(eng.shownBody, () => eng.recognizeHoles(), eng.texts);
}

/** The flat pattern of a sheet metal part, for its drawing, kept with the solid it was found for. */
const flats = new WeakMap<object, Pick<PartMeta, "flat" | "flatError">>();
function flatOf(eng: Engine): Pick<PartMeta, "flat" | "flatError"> {
  const body = eng.shownBody;
  if (!body) return {};
  let got = flats.get(body);
  if (!got) {
    try {
      got = { flat: eng.flatPattern() };
    } catch (err: any) {
      const msg = String(err?.message ?? err);
      got = /no sheet metal feature/.test(msg) ? {} : { flatError: msg };
    }
    flats.set(body, got);
  }
  return got;
}

/** The words of a part drawing, with the text shapes of the part, which the drawing calls out by a note, and the flat pattern of a sheet metal part. */
const partMeta = (meta: PartMeta): PartMeta => ({ ...meta, ...(engine?.texts.length ? { texts: engine.texts } : {}), ...(engine ? flatOf(engine) : {}) });

/**
 * The placed solids of an assembly, from the parts built last. A part with no solid is left out. A part whose build
 * has left the cache would be left out with no word, so that is an error.
 */
function placedBodies(items: { id: string; name: string; key: string; pos: any; quat: any; color?: string; item?: string; hardware?: boolean; whole?: boolean; off?: any }[]): PlacedBody[] {
  const keys = new Set(items.map((i) => i.key));
  if ([...keys].some((k) => !partEngines.has(k))) {
    const max = maxPartEngines();
    throw new Error(`The assembly has ${keys.size.toLocaleString("en-US")} different parts, more than the ${max.toLocaleString("en-US")} the kernel holds at once${K.native ? "" : ". The desktop app holds 20,000"}`);
  }
  const out: PlacedBody[] = [];
  for (const i of items) {
    const body = partEngines.get(i.key)?.body;
    if (body) out.push({ id: i.id, name: i.name, body, pos: i.pos, quat: i.quat, color: i.color, part: i.item ?? i.key, ...(i.hardware ? { hardware: true } : {}), ...(i.whole ? { whole: true } : {}), ...(i.off ? { off: i.off } : {}) });
  }
  return out;
}

/**
 * The drawings of the parts of an assembly drawn last, by solid and then by the words and settings of the drawing: the
 * preview of an assembly drawing shows one part at a time, and the PDF draws them all again.
 */
const partSheets = new WeakMap<object, Map<string, Sheet>>();

/** The solids of the parts drawn turned (PartSheetRef.turn), by part: one each, made again when the part or the turn changes. */
const turnedParts = new Map<string, { from: object; sig: string; body: any; texts: TextMark[] }>();

function forgetTurned(key: string): void {
  const t = turnedParts.get(key);
  if (t && !K.native) t.body.delete();
  turnedParts.delete(key);
}

/** The solid of a part turned as its drawing has it, with its texts. */
function turnedPart(key: string, pe: Engine, body: any, turn: Quat): { body: any; texts: TextMark[] } {
  const sig = turn.map((x) => x.toFixed(9)).join(",");
  const was = turnedParts.get(key);
  if (was && was.from === body && was.sig === sig) return was;
  forgetTurned(key);
  const { axis, deg } = quatTurn(turn);
  const t = { from: body, sig, body: body.clone().rotate(deg, [0, 0, 0], axis), texts: pe.texts.map((m) => turnText(m, turn)) };
  turnedParts.set(key, t);
  return t;
}

/** The solid of a part of an assembly as built last for the assembly (buildPart with `body`), with what its drawing needs. */
function partToDraw(p: PartSheetRef) {
  const pe = partEngines.get(p.key);
  const shown = pe?.shownBody;
  if (!pe || !shown) throw new Error(`${p.meta.name} has no solid to draw`);
  const flat = flatOf(pe);
  if (!p.turn) {
    const meta = { ...p.meta, ...(pe.texts.length ? { texts: pe.texts } : {}), ...flat };
    return { body: shown, meta, inv: inventoryOf(shown, () => pe.recognizeHoles(), pe.texts) };
  }
  // The holes of the turned solid are found on that solid: a copy has faces of its own.
  const { body, texts } = turnedPart(p.key, pe, shown, p.turn);
  const holes = () => {
    const [lo, hi] = body.boundingBox.bounds as [number[], number[]];
    const mesh = tessellate(body, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 100);
    const names = pe.namesOn(body);
    return recognizeHoles(body, (q) => pointInMesh(mesh.positions, mesh.indices, q), (h) => names.get(h));
  };
  return { body, meta: { ...p.meta, ...(texts.length ? { texts } : {}), ...flat }, inv: inventoryOf(body, holes, texts) };
}

/** The drawing of a part of an assembly. */
function partSheetOf(p: PartSheetRef): Sheet {
  const { body, meta, inv } = partToDraw(p);
  let kept = partSheets.get(body);
  if (!kept) partSheets.set(body, (kept = new Map()));
  const sig = JSON.stringify([p.meta, p.settings ?? null]);
  let sheet = kept.get(sig);
  if (!sheet) {
    sheet = drawingSheet(body, meta, p.settings, inv);
    // A few settings of each part at most: the drafter, the units or a part number changed in the dialog.
    if (kept.size >= 4) kept.delete(kept.keys().next().value!);
    kept.set(sig, sheet);
  }
  return sheet;
}

/** What the desktop app adds to the kernel: the geometry cache on disk (geomcache.ts). Absent in the browser. */
export interface DiskCache {
  splitSTEPFile(path: string, legacy?: boolean): Promise<unknown>;
  meshGet(features: any[], opts: object): BuildResult | null;
  meshPut(features: any[], opts: object, result: BuildResult): void;
  /** False if a solid that the features name in the cache is not there (a mesh alone is then not enough). */
  hasRefs(features: any[]): boolean;
}
let disk: DiskCache | null = null;
export function useDiskCache(d: DiskCache): void {
  disk = d;
}

/** What the desktop app adds for the finite-element analysis: gmsh, which meshes a solid (gmsh.ts). Absent in the browser. */
let mesher: Mesher | null = null;
export function useMesher(m: Mesher): void {
  mesher = m;
}

/** Builds of parts for display, as an assembly asks for them (a part with very fine detail gets a lighter mesh). */
const PART_MESH = { mesh: true, maxTriangles: 40000 } as const;

export interface HostReply {
  reply: { id: number; ok: boolean; result?: any; error?: string };
  /** Buffers of the reply that can be handed over without a copy. */
  transfer: ArrayBuffer[];
}

/** The steps of a study for the window: a new stage at once, the steps of a stage at most twice a second. */
function reporter(progress?: (p: StudyProgress) => void): ((what: string, k?: number, rel?: number) => void) | undefined {
  if (!progress) return undefined;
  let stage = "";
  let last = 0;
  return (what, k, rel) => {
    const now = Date.now();
    if (what === stage && now - last < 500) return;
    stage = what;
    last = now;
    progress({ stage: what, step: k, residual: rel });
  };
}

/** Answer one request. `ready` resolves when the kernel is loaded. A study reports its stages through `progress`. */
export async function answer(ready: Promise<void>, msg: { id: number; type: string; payload?: any }, progress?: (p: StudyProgress) => void): Promise<HostReply> {
  const { id, type, payload } = msg;
  try {
    await ready;
    const eng = (engine ??= new Engine());
    let result: any;
    const transfer: ArrayBuffer[] = [];
    switch (type) {
      case "init":
        result = true;
        break;
      case "rebuild": {
        await eng.prepare(payload.features);
        result = eng.rebuild(payload.features, payload.light ? { ...PART_MESH, upTo: payload.upTo } : { upTo: payload.upTo, mesh: true });
        if (result.mesh) {
          transfer.push(
            result.mesh.positions.buffer,
            result.mesh.normals.buffer,
            result.mesh.indices.buffer,
            result.mesh.lines.buffer,
          );
        }
        break;
      }
      case "buildPart": {
        // A part whose build is in the cache on disk is drawn from there. The solid is built later, and only if a
        // tool asks for the solid (`body`: a check for overlaps, a drawing, an export).
        if (disk && !payload.body && disk.hasRefs(payload.features)) {
          const kept = disk.meshGet(payload.features, PART_MESH);
          if (kept) {
            result = { ...kept, cached: true };
            if (result.mesh) transfer.push(result.mesh.positions.buffer, result.mesh.normals.buffer, result.mesh.indices.buffer, result.mesh.lines.buffer);
            break;
          }
        }
        const pe = holdPart(payload.key);
        await pe.prepare(payload.features);
        // In an assembly a part is one of many on screen: a part with very fine detail gets a lighter mesh.
        result = pe.rebuild(payload.features, payload.body ? { mesh: false } : PART_MESH);
        // A build that took a while, or of an imported solid, is kept on disk for the next time the part is opened.
        if (disk && !payload.body && (result.ms >= 100 || payload.features.some((f: any) => f.type === "import"))) disk.meshPut(payload.features, PART_MESH, result);
        if (result.mesh) transfer.push(result.mesh.positions.buffer, result.mesh.normals.buffer, result.mesh.indices.buffer, result.mesh.lines.buffer);
        break;
      }
      case "modelMeshes": {
        // The solids of parts of an assembly meshed for a scaled model, at the tolerance of the model's scale. A part
        // that is one solid of the geometry cache is read from the cache and meshed as read; a build of the part takes
        // ten times as long. Another part is built here if the kernel does not hold its solid. A part with no solid gets
        // no mesh (null).
        const out: ({ key: string; positions: Float32Array; indices: Uint32Array } | null)[] = [];
        for (const { key, features, tolerance } of payload.parts as { key: string; features: any[]; tolerance: number }[]) {
          let read: any = null;
          try {
            let body = partEngines.get(key)?.body ?? null;
            const only = features.length === 1 ? features[0] : null;
            if (!body && only?.type === "import" && only.format === "ref" && !only.suppressed) body = read = readRef(only.data);
            else if (!body) {
              const pe = holdPart(key);
              await pe.prepare(features);
              pe.rebuild(features, { mesh: false });
              body = pe.body;
            }
            if (!body) {
              out.push(null);
              continue;
            }
            const m = body.mesh({ tolerance, angularTolerance: payload.angle });
            const positions = new Float32Array(m.vertices);
            const indices = new Uint32Array(m.triangles);
            out.push({ key, positions, indices });
            transfer.push(positions.buffer as ArrayBuffer, indices.buffer as ArrayBuffer);
          } catch {
            out.push(null);
          } finally {
            read?.delete?.();
          }
        }
        result = out;
        break;
      }
      case "asmOverlaps":
        result = overlaps(placedBodies(payload.items));
        break;
      case "asmClearances":
        result = clearances(placedBodies(payload.items), payload.limit);
        break;
      case "asmSTEP":
        result = await assemblySTEP(placedBodies(payload.items)).arrayBuffer();
        transfer.push(result);
        break;
      case "asmIGES":
        result = await assemblyIGES(placedBodies(payload.items)).arrayBuffer();
        transfer.push(result);
        break;
      case "igesToSTEP":
        result = await igesToSTEP(payload.text);
        break;
      case "asmSheet":
        result = assemblySheet(placedBodies(payload.items), payload.meta, payload.settings);
        break;
      case "asmPartSheet":
        result = partSheetOf(payload.part);
        break;
      case "asmPartCheck": {
        const { body, meta, inv } = partToDraw(payload.part);
        result = drawingCheck(body, meta, payload.part.settings, inv);
        break;
      }
      case "asmDrawing": {
        // The assembly as placed, on the same sheet as a part drawing; then the drawing of each part asked for.
        const sheet = assemblySheet(placedBodies(payload.items), payload.meta, payload.settings);
        const sheets = [...sheetsOf(sheet), ...((payload.parts ?? []) as PartSheetRef[]).flatMap((p) => sheetsOf(partSheetOf(p)))];
        if (payload.format === "pdf") {
          result = sheetsToPDF(sheets, payload.meta.name).buffer;
          transfer.push(result);
        } else result = sheetsToDXF(sheets);
        break;
      }
      case "splitSTEP":
        result = await splitSTEP(payload.text);
        break;
      case "splitSTEPFile":
        if (!disk) throw new Error("A STEP file is read from disk only by the desktop app");
        result = await disk.splitSTEPFile(payload.path, !!payload.legacy);
        break;
      case "forgetParts": {
        for (const key of payload.keys as string[]) {
          partEngines.get(key)?.dispose();
          partEngines.delete(key);
          forgetTurned(key);
        }
        if (!partEngines.size) forgetSharedImports();
        result = true;
        break;
      }
      case "dropParts": {
        for (const [key, pe] of partEngines) {
          if ((payload.keep as string[]).includes(key)) continue;
          pe.dispose();
          partEngines.delete(key);
          forgetTurned(key);
        }
        if (!(payload.keep as string[]).length) forgetSharedImports();
        result = true;
        break;
      }
      case "exportSTEP":
        result = await eng.exportSTEP().arrayBuffer();
        transfer.push(result);
        break;
      case "exportIGES":
        result = await eng.exportIGES().arrayBuffer();
        transfer.push(result);
        break;
      case "exportSTL":
        result = await eng.exportSTL().arrayBuffer();
        transfer.push(result);
        break;
      case "recognizeHoles":
        result = eng.recognizeHoles();
        break;
      case "sldprtFeatures":
        result = await importFeatures(payload.bytes);
        break;
      case "printPart": {
        // The part is built again, with the changes for the print, on an engine of its own: the part on screen keeps
        // its build. A part of an assembly is built here too: the engine of the part tools holds another part then.
        const o = payload.print as PrintBuild;
        printEngine ??= new Engine();
        const built = await buildForPrint(printEngine, payload.features, o, { mesh: !!payload.preview });
        const plan = { changes: built.plan.changes, skipped: built.plan.skipped };
        if (payload.preview) {
          result = { result: built.result, plan };
          const m = built.result.mesh;
          if (m) transfer.push(...([m.positions, m.normals, m.indices, m.lines].map((a) => a.buffer) as ArrayBuffer[]));
        } else {
          // A bore cut larger for a fit takes a teardrop too when the part has teardrops and the bore lies on its side.
          const up = o.choices.teardrop ? { dir: [0 - o.down[0], 0 - o.down[1], 0 - o.down[2]] as V3, limit: Math.sin((o.choices.angle * Math.PI) / 180) } : undefined;
          const mesh = printEngine.printMesh(payload.fits ?? [], up);
          result = { mesh, plan };
          transfer.push(...([mesh.positions, mesh.normals, mesh.indices].map((a) => a.buffer) as ArrayBuffer[]));
        }
        break;
      }
      case "measure":
        result = measureRefs(eng.shownBody, payload.refs);
        break;
      case "asmMeasure": {
        const items = payload.items as { key: string; pos: any; quat: any; ref: any }[];
        result = measurePlacedRefs(
          items.map((i) => {
            const body = partEngines.get(i.key)?.body;
            if (!body) throw new Error("The part is no longer built; measure again");
            return { body, pos: i.pos, quat: i.quat, ref: i.ref };
          }),
        );
        break;
      }
      case "feInput":
        result = feInput(eng.shownBody, payload.faceIds);
        break;
      case "feSolve": {
        if (!mesher) throw new Error("The analysis runs in the desktop app, which meshes the part with gmsh");
        result = await feSolve(payload, mesher, reporter(progress));
        const s = result.surface;
        for (const a of new Set([s.positions, s.indices, s.triSurface, s.displacement, s.stress, s.temperature, ...(s.modes ?? [])].map((x) => x?.buffer))) if (a) transfer.push(a);
        break;
      }
      case "feAsmInput":
        // The solids of the parts of an assembly study, as built for the assembly (buildPart with `body`).
        result = feAsmInput(payload.parts, (key) => partEngines.get(key)?.body ?? null);
        break;
      case "feAsmSolve": {
        if (!mesher) throw new Error("The analysis runs in the desktop app, which meshes the parts with gmsh");
        result = await feAsmSolve(payload, mesher, reporter(progress));
        const s = result.surface;
        for (const a of new Set([s.positions, s.indices, s.triSurface, s.displacement, s.stress, s.temperature, s.plain, ...(s.modes ?? [])].map((x) => x?.buffer))) if (a) transfer.push(a);
        break;
      }
      case "dxfFace":
        result = faceToDXF(eng.shownBody, payload.faceId);
        break;
      case "dxfSketch":
        result = sketchToDXF(payload.profiles);
        break;
      case "dxfProjection":
        result = projectionToDXF(eng.shownBody, payload.view);
        break;
      case "flatPattern":
        result = eng.flatPattern();
        break;
      case "sheetCheck":
        result = eng.sheetCheck(payload?.material);
        break;
      case "flatResult":
        result = eng.flatResult();
        break;
      case "flatDXF":
        result = writeDXF(eng.flatPattern().prims);
        break;
      case "drawingSheet":
        result = drawingSheet(eng.shownBody, partMeta(payload.meta), payload.settings, partInventory());
        break;
      case "drawingCheck":
        result = drawingCheck(eng.shownBody, partMeta(payload.meta), payload.settings, partInventory()!);
        break;
      case "drawingDXF":
        result = sheetToDXF(drawingSheet(eng.shownBody, partMeta(payload.meta), payload.settings, partInventory()));
        break;
      case "drawingPDF":
        result = sheetToPDF(drawingSheet(eng.shownBody, partMeta(payload.meta), payload.settings, partInventory()), payload.meta.name).buffer;
        transfer.push(result);
        break;
      default:
        throw new Error(`Unknown request ${type}`);
    }
    return { reply: { id, ok: true, result }, transfer };
  } catch (err: any) {
    return { reply: { id, ok: false, error: String(err?.message ?? err), ...(err?.loose ? { loose: err.loose } : {}) }, transfer: [] };
  }
}
