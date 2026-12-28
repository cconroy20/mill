// Opening files: SolidWorks parts and assemblies (as features when the features rebuild the stored solid), and large
// STEP files that the native kernel reads from disk.
import { busyWhile } from "./busy.ts";
import { purchaseRules, stepPart } from "./asmui.ts";
import { purchasedByName } from "./purchased.ts";
import { bulkPlacer, emptyAssembly } from "./assembly.ts";
import { copyAffixes, fileKey, locateParts, partFiles, placements, readAssembly, withAffix } from "./sldprt/assembly.ts";
import type { SwComponent } from "./sldprt/assembly.ts";
import type { PartDocument } from "./model.ts";
import { emptyDocument, newId } from "./model.ts";
import { h } from "./util.ts";
import { identifyHoles, identifyHolesOnImport, partHoles } from "./holetools.ts";
import { asm, docBuilt, importSettled, inNewTab, kernel, layOnGround, native, openText, renderHistoryButtons, setDocument, state, toast } from "./app.ts";
import type { HolesMade } from "./holetools.ts";

// A .SLDPRT holds the exact solid that SolidWorks made, as a Parasolid transmit: src/sldprt turns that solid into
// STEP text, which comes in as any STEP file does. The work runs in a worker of its own.

export const isSldprt = (name: string) => /\.sldprt$/i.test(name);
/** The worker that converts SolidWorks parts, and how to fail each request it has in hand. */
let sldWorker: { w: Worker; waiting: Map<number, (err: Error) => void> } | null = null;
let sldSeq = 0;
/** A conversion that runs longer than this is stopped. */
const SLD_LIMIT = 5 * 60000;

/** End the worker: each request in hand fails with `err`, and the next request starts a new worker. */
function stopSldWorker(one: NonNullable<typeof sldWorker>, err: Error): void {
  one.w.terminate();
  if (sldWorker === one) sldWorker = null;
  for (const fail of [...one.waiting.values()]) fail(err);
  one.waiting.clear();
}

/** The STEP text of a SolidWorks part, and the converter's warnings. */
function sldprtStep(name: string, bytes: Uint8Array): Promise<{ step: string; warnings: string[]; surfaces?: number }> {
  return busyWhile("Reading the SolidWorks file", convertSldprt(name, bytes));
}
function convertSldprt(name: string, bytes: Uint8Array): Promise<{ step: string; warnings: string[]; surfaces?: number }> {
  if (!sldWorker) {
    const one = { w: new Worker(new URL("./sldprt/worker.ts", import.meta.url), { type: "module" }), waiting: new Map<number, (err: Error) => void>() };
    // A worker that stops (out of memory, for one) would leave the request waiting with no word.
    one.w.addEventListener("error", (ev) => {
      ev.preventDefault();
      stopSldWorker(one, new Error(ev.message || "the converter stopped"));
    });
    sldWorker = one;
  }
  const one = sldWorker;
  const id = ++sldSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => stopSldWorker(one, new Error(`the conversion took longer than ${SLD_LIMIT / 60000} minutes and was stopped`)), SLD_LIMIT);
    const done = () => {
      clearTimeout(timer);
      one.w.removeEventListener("message", on);
      one.waiting.delete(id);
    };
    const on = (ev: MessageEvent) => {
      if (ev.data?.id !== id) return;
      done();
      if (ev.data.ok) resolve(ev.data);
      else reject(Object.assign(new Error(ev.data.message), { code: ev.data.code }));
    };
    one.waiting.set(id, (err) => {
      done();
      reject(err);
    });
    one.w.addEventListener("message", on);
    one.w.postMessage({ id, name, bytes });
  });
}

/** What follows "Imported <name>" for a converted SolidWorks part: the approximations made, if any. */
function sldprtNote(warnings: string[]): string {
  const has = (...keys: string[]) => warnings.some((w) => keys.some((k) => w.startsWith(`${k}:`)));
  let note = "";
  if (has("rolling_ball_blend", "intersection_curve", "sp_curve", "blend_trimmed", "cliff_edge_blend", "tolerant_edge")) note += ". Blends and some curved edges are close approximations of the SolidWorks surfaces";
  if (has("non_solid_bodies")) note += ". Surface bodies were left out";
  return note;
}

/** The reason a SolidWorks part could not be read, for a message. */
function sldprtError(name: string, err: any): string {
  switch (err?.code) {
    case "no_parasolid_geometry":
      return `${name} holds no solid that Mill can read. Mill reads SolidWorks parts (.SLDPRT) and assemblies (.SLDASM); drawings are not read`;
    case "empty_step":
      return `${name} holds no solid body`;
    case "unsupported_surface":
    case "unsupported_curve":
    case "unsupported_topology":
      return `${name} uses geometry that Mill cannot convert yet (${err.message}). Export a STEP file from SolidWorks instead`;
    default:
      return `Mill could not read ${name}: ${err?.message ?? err}`;
  }
}

/** File > Identify Holes on Import, on a part just opened: the holes belong to the opened document, not to an undo step. */
export async function importHoles(): Promise<HolesMade> {
  await docBuilt;
  const base = state.undo.length;
  const made = await identifyHoles(true, true);
  state.undo.splice(base);
  renderHistoryButtons();
  return made;
}

/** The end of the note on opening a file: the cuts and holes of the solid that became Hole features, and the holes left. */
export function holesNote(h: HolesMade): string {
  const n = h.cuts.length;
  let t = n === 1 ? ". 1 cut is now a hole" : n ? `. ${n} cuts are now holes` : "";
  if (h.solid) t += h.solid === 1 ? ". 1 hole of the solid is now a Hole feature" : `. ${h.solid} holes of the solid are now Hole features`;
  if (h.left) {
    const which = h.solid ? (h.left === 1 ? "the other round hole" : `the other ${h.left} round holes`) : h.left === 1 ? "the round hole of the solid" : `the ${h.left} round holes of the solid`;
    t += `. Tools > Identify Holes makes Hole features of ${which}`;
  }
  return t;
}

/** The notes of the SolidWorks feature reader (how each extrude, cut and revolve was settled) go to the log of the desktop app. */
function logImportNotes(name: string, f: { notes: string[] }): void {
  for (const n of f.notes) native?.log?.("note", `${name}: ${n}`);
}

/**
 * Open a SolidWorks part: as Mill features when the features of the file rebuild the solid stored in the file, and
 * otherwise as an imported solid, the way a STEP file opens, with the feature that stopped the rebuild named.
 */
export async function openSldprt(name: string, bytes: Uint8Array): Promise<void> {
  toast(`Reading ${name}`, 600000, true);
  let why = "";
  try {
    const f = await kernel.sldprtFeatures(bytes);
    logImportNotes(name, f);
    if (f.ok) {
      const base = name.replace(/\.[^.]+$/, "");
      let holes: HolesMade = { cuts: [], solid: 0, left: 0 };
      void inNewTab(async () => {
        setDocument({ ...emptyDocument(base), features: f.features });
        if (identifyHolesOnImport()) holes = await importHoles();
        await layOnGround();
        importSettled();
      }).then(() => toast(`Opened ${name} as editable features${holesNote(holes)}`, 5000));
      return;
    }
    if (f.failed) why = f.failed.name ? `. The features stop at ${f.failed.name}: ${f.failed.reason}` : `. ${f.failed.reason}`;
  } catch (err: any) {
    why = `. The features could not be read: ${err?.message ?? err}`;
  }
  try {
    const r = await sldprtStep(name, bytes);
    // A part of surfaces only (no solid) opens as those surfaces.
    openText(name, r.step, null, `${r.surfaces ? " as surfaces" : " as a solid"}${why}${sldprtNote(r.warnings)}`);
  } catch (err) {
    toast(sldprtError(name, err), 8000);
  }
}

/** A SolidWorks part added to the assembly in view, or put in place of the parts `replace`. */
export async function sldprtToAssembly(file: File, replace: string[] | null): Promise<void> {
  toast(`Reading ${file.name}`, 600000, true);
  try {
    const r = await sldprtStep(file.name, new Uint8Array(await file.arrayBuffer()));
    if (replace) await asm.replaceFile(replace, file.name, r.step);
    else await asm.addFile(file.name, r.step);
  } catch (err) {
    toast(sldprtError(file.name, err), 8000);
  }
}

/**
 * A SolidWorks part as a part document: Mill features where the features of the file rebuild the solid stored in the
 * file, else the stored solid. `why` says why the features were not used. With `solid` the features are not read.
 */
async function sldprtDocument(name: string, bytes: Uint8Array, solid = false): Promise<{ doc: PartDocument; features: boolean; why: string }> {
  const base = name.replace(/\.[^.]+$/, "");
  let why = solid ? "a bought part comes in as the stored solid" : "";
  if (!solid) try {
    const f = await kernel.sldprtFeatures(bytes);
    logImportNotes(name, f);
    if (f.ok) return { doc: { ...emptyDocument(base), features: f.features }, features: true, why };
    if (f.failed) why = f.failed.name ? `the features stop at ${f.failed.name}: ${f.failed.reason}` : f.failed.reason;
  } catch (err: any) {
    why = `the features could not be read: ${err?.message ?? err}`;
  }
  const r = await sldprtStep(name, bytes);
  return { doc: stepPart(base, r.step), features: false, why };
}

/** A list of names for a message: the first few, then how many more. */
export function someNames(names: string[], most = 4): string {
  const shown = names.slice(0, most).join(", ");
  return names.length > most ? `${shown} and ${names.length - most} more` : shown;
}

/**
 * Open a SolidWorks assembly. Each part file it names is read once (as Mill features where they rebuild the part,
 * else as the stored solid) and placed wherever SolidWorks placed it. Sub-assemblies become sub-assemblies, a
 * suppressed component is left out and a hidden one comes in hidden. The desktop app looks for the part files in
 * the folder of the assembly and the folders inside it; in a browser the part files are chosen with the assembly.
 */
export async function openSldasm(name: string, bytes: Uint8Array, from: { path?: string | null; files?: File[] }): Promise<void> {
  const base = name.replace(/\.[^.]+$/, "");
  let list;
  try {
    list = placements(readAssembly(bytes));
  } catch (err: any) {
    return void toast(`Mill could not read ${name}: ${err?.message ?? err}`, 8000);
  }
  if (!list.length) return void toast(`${name} places no parts`, 6000);
  const files = partFiles(list);
  // Where each part file is: by path beside the assembly (desktop app), or among the files chosen with it. A part file
  // is looked for under the name the assembly gives, then under that name as a copy of the design renamed the files.
  const read = new Map<string, () => Promise<Uint8Array | null>>();
  let renamed: [string, string] | undefined;
  if (from.path && native?.findParts && native.readPart) {
    toast(`Looking for the parts of ${name}`, 600000, true);
    const names = [...files, ...copyAffixes(name).flatMap((a) => files.map((f) => withAffix(f, a)))];
    const paths = await native.findParts(from.path, names);
    const byName = new Map(names.map((n, k) => [fileKey(n), paths[k]]));
    const where = locateParts(name, files, (n) => byName.get(fileKey(n)) ?? null);
    renamed = where.affix;
    files.forEach((f, k) => {
      const p = where.at[k];
      if (p) read.set(fileKey(f), async () => {
        const b = await native!.readPart!(p);
        return b ? new Uint8Array(b) : null;
      });
    });
  } else {
    const chosen = new Map((from.files ?? []).map((file) => [fileKey(file.name), file]));
    const where = locateParts(name, files, (n) => chosen.get(fileKey(n)) ?? null);
    renamed = where.affix;
    files.forEach((f, k) => {
      const file = where.at[k];
      if (file) read.set(fileKey(f), async () => new Uint8Array(await file.arrayBuffer()));
    });
  }
  const docs = new Map<string, PartDocument>();
  const missing: string[] = [];
  const unread: string[] = [];
  const empty: string[] = [];
  let features = 0;
  let holes = 0;
  const rules = purchaseRules();
  // The desktop app reads several part files at a time, each on a kernel process of its own. The builds that find
  // holes take the main kernel, one part at a time.
  let kernelFree: Promise<unknown> = Promise.resolve();
  let done = 0;
  const readPart = async (f: string): Promise<void> => {
    const get = read.get(fileKey(f));
    const got = get ? await get() : null;
    if (!got) {
      missing.push(f);
      return;
    }
    toast(`Reading the parts of ${name}: ${done} of ${files.length}`, 600000, true);
    try {
      // A part bought by name (a catalog number, a screw) comes in as the stored solid, as it is: reading the features
      // of a screw with a modeled thread can take minutes, and a bought part is not edited or drawn.
      const bought = purchasedByName(f.replace(/\.[^.]+$/, ""), rules.prefixes);
      const r = await sldprtDocument(f, got, bought);
      if (r.features && identifyHolesOnImport()) {
        const turn = kernelFree.then(() => partHoles(r.doc));
        kernelFree = turn;
        holes += await turn;
      }
      docs.set(fileKey(f), r.doc);
      if (r.features) features++;
    } catch (err: any) {
      // A part of sketches or reference geometry alone holds no body.
      if (err?.code === "empty_step" || err?.code === "no_parasolid_geometry") empty.push(f);
      else unread.push(f);
      native?.log?.("note", sldprtError(f, err));
    }
  };
  const queue = [...files];
  const reader = async (): Promise<void> => {
    for (let f = queue.shift(); f !== undefined; f = queue.shift()) {
      await readPart(f);
      done++;
    }
  };
  await Promise.all(Array.from({ length: kernel.native ? 3 : 1 }, reader));
  if (!docs.size) {
    const how = from.path ? "beside the assembly" : "among the files chosen with the assembly. Choose the assembly and the part files together";
    return void toast(`None of the ${files.length} part files of ${name} were found ${how}`, 10000);
  }
  // The assembly: one part per file, placed once per component; a sub-assembly becomes a group the first time one of
  // its parts is placed.
  const doc = emptyAssembly(base);
  const placer = bulkPlacer(doc);
  const partIds = new Map<string, string>();
  const groupIds = new Map<SwComponent, string>();
  const configs = new Map<string, Set<string>>();
  let placed = 0;
  for (const p of list) {
    const key = fileKey(p.component.file);
    const part = docs.get(key);
    if (!part) continue;
    let id = partIds.get(key);
    if (!id) partIds.set(key, (id = placer.part(part, p.component.file).id));
    const inst = placer.place(id);
    inst.pos = p.pos;
    inst.quat = p.quat;
    if (p.hidden) inst.hidden = true;
    let parent: string | undefined;
    for (const c of p.within) {
      let g = groupIds.get(c);
      if (!g) {
        groupIds.set(c, (g = newId("gr")));
        (doc.groups ??= []).push({ id: g, name: c.name.replace(/<1>$/, ""), ...(parent ? { parent } : {}) });
      }
      parent = g;
    }
    if (parent) inst.group = parent;
    if (!configs.has(key)) configs.set(key, new Set());
    configs.get(key)!.add(p.component.configuration);
    placed++;
  }
  const virtual = list.filter((p) => p.component.virtual).map((p) => p.component.name);
  const sizes = files.filter((f) => (configs.get(fileKey(f))?.size ?? 0) > 1);
  let note = `${placed} placed part${placed === 1 ? "" : "s"} from ${docs.size} part file${docs.size === 1 ? "" : "s"}, ${features} as editable features`;
  if (holes) note += `. ${holes === 1 ? "1 cut is now a hole" : `${holes} cuts are now holes`}`;
  if (renamed) note += `. The part files were found with "${renamed[0] || renamed[1]}" ${renamed[0] ? "before" : "after"} their names`;
  if (missing.length) note += `. Not found ${from.path ? "beside the assembly" : "among the chosen files"}: ${someNames(missing)}`;
  if (empty.length) note += `. No solid in: ${someNames(empty)}`;
  if (unread.length) note += `. Could not be read: ${someNames(unread)}`;
  if (virtual.length) note += `. Parts stored inside the assembly are not read yet: ${someNames(virtual)}`;
  if (sizes.length) note += `. Used in more than one configuration, shown as saved: ${someNames(sizes)}`;
  await inNewTab(() => asm.start(doc));
  toast(`Opened ${name}: ${note}`, missing.length || unread.length || empty.length || virtual.length || sizes.length ? 12000 : 5000);
}

export async function openFile(file: File, others: File[] = []): Promise<void> {
  if (/\.slddrw$/i.test(file.name)) return void toast(`Mill does not read SolidWorks drawings such as ${file.name}. Open the assembly (.SLDASM) or a part (.SLDPRT) that the drawing shows`, 8000);
  if (/\.sldasm$/i.test(file.name)) return openSldasm(file.name, new Uint8Array(await file.arrayBuffer()), { path: native?.pathOf?.(file) || null, files: others });
  if (isSldprt(file.name)) return openSldprt(file.name, new Uint8Array(await file.arrayBuffer()));
  // The desktop app opens an assembly file by path: a copy for sharing holds geometry that the main process unpacks.
  const at = /\.millasm$/i.test(file.name) && native?.openPath ? native.pathOf?.(file) : "";
  if (at) return native!.openPath!(at);
  const path = largeStepPath(file);
  if (path) return openStepPath(file.name, path, file.size);
  openText(file.name, await file.text());
}

/**
 * A STEP file at least this large is read from disk by the kernel of the desktop app, and the geometry of the
 * parts goes to the geometry cache: the document then holds no geometry. Smaller files keep the geometry in the
 * document, which stays one file. (Tests set a lower size through localStorage.)
 */
function largeStepBytes(): number {
  const mb = Number(localStorage.getItem("mill-large-step-mb"));
  return (Number.isFinite(mb) && mb > 0 ? mb : 50) * 1e6;
}

/** The path of a file the user chose, if the file is a large STEP file that the native kernel can read from disk. */
export function largeStepPath(file: File): string | null {
  if (!native || !kernel.native || !/\.(step|stp)$/i.test(file.name) || file.size < largeStepBytes()) return null;
  return native.pathOf?.(file) || null;
}

/** Opens a STEP file that the kernel reads from disk, as an assembly in a tab of its own. */
export function openStepPath(name: string, path: string, bytes: number): void {
  if (!kernel.native) return void toast(`${name} is too large for the built-in kernel. The desktop app with the native kernel reads files of any size`, 6000);
  const base = name.replace(/\.[^.]+$/, "");
  void inNewTab(() => asm.start(emptyAssembly(base))).then(() => asm.addStepFile(name, path, bytes));
}
