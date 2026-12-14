// A SolidWorks assembly (.SLDASM): which parts it places, and where. The file holds no geometry of its parts: each
// component names a part file (.SLDPRT) or a sub-assembly by the full path the file had on the computer where the
// assembly was saved. The tree is the XML stream swXmlContents/COMPINSTANCETREE:
//
//   swHeader      one swFile per file used (swDocType PART or ASSEMBLY, swPath), the assembly itself included
//   swModelList   one swModel per file and configuration (swFileRef, swConfigurationName, swBoundingBox in meters);
//                 the model of an assembly holds one swReference per component
//   swReference   a component: swModelRef (the model it places), swName and swReferenceNumber (shown as name<n>),
//                 swSuppressed, swHidden, swExcludeFromBOM, swIsVirtualComponent, and swTransform
//
// swTransform is 16 numbers: the three rows of a rotation R, each followed by a 0, then a translation t in meters
// and a 1. A point p of the component goes to p R + t (p as a row). Written out in this order, the 16 numbers are the
// matrix that takes column vectors, stored by columns (the order three.js and matrixOf use). The components of a
// sub-assembly are placed in the frame of the sub-assembly, so placements compose down the tree. (Checked on
// assemblies from SolidWorks 2018 to 2025: the parts placed so fill the box that SolidWorks stores for the assembly.)
// Pure module: no DOM, no kernel.
import { readStream } from "./container.ts";
import type { Quat } from "../assembly.ts";
import type { V3 } from "../model.ts";

export interface SwComponent {
  /** The name SolidWorks shows: the name of the file and the number of the copy, as in 84.60.00533<1>. */
  name: string;
  /** The name of the file, as saved (without the folders). */
  file: string;
  /** The full path the file had when the assembly was saved. */
  path: string;
  kind: "part" | "assembly";
  configuration: string;
  suppressed: boolean;
  hidden: boolean;
  /** Stored inside the assembly file instead of a file of its own (a virtual component). */
  virtual: boolean;
  /** The placement in the frame of the assembly that holds the component (see above), in meters. */
  matrix: number[];
  /** The box of the model, in its own frame, in meters, where SolidWorks stored one: min x, y, z, then max x, y, z. */
  box?: number[];
  /** The components of a sub-assembly. */
  children: SwComponent[];
}

export interface SwAssembly {
  components: SwComponent[];
  /** The box of the whole assembly, in meters, as for a component. */
  box?: number[];
}

/** A part placed by the assembly, in the frame of the top assembly, in millimeters. */
export interface SwPlacement {
  component: SwComponent;
  pos: V3;
  quat: Quat;
  /** The placement as a matrix, as matrixOf gives it, in millimeters. */
  matrix: number[];
  /** The sub-assemblies that hold the part, outermost first. */
  within: SwComponent[];
  /** Hidden in SolidWorks, itself or through a sub-assembly that holds it. */
  hidden: boolean;
}

const ENTITIES: Record<string, string> = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'" };
const unescape = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENTITIES[e] ?? m)));
const attrs = (tag: string) => {
  const out = new Map<string, string>();
  for (const m of tag.matchAll(/\s([\w:]+)="([^"]*)"/g)) out.set(m[1], unescape(m[2]));
  return out;
};
const numbers = (s: string | undefined) => (s ?? "").trim().split(/\s+/).filter(Boolean).map(Number);
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** The most components the tree of one assembly may hold, sub-assemblies counted at each placement. */
export const MAX_COMPONENTS = 500_000;

/** The component tree of an assembly from the XML of swXmlContents/COMPINSTANCETREE. */
export function parseComponentTree(xml: string): SwAssembly {
  const files = new Map<string, { kind: "part" | "assembly"; path: string }>();
  for (const m of xml.matchAll(/<swFile\b[^>]*>/g)) {
    const a = attrs(m[0]);
    files.set(a.get("id") ?? "", { kind: /^ASSEMBLY$/i.test(a.get("swDocType") ?? "") ? "assembly" : "part", path: a.get("swPath") ?? "" });
  }
  // Each model: its own attributes and the components it holds (the references up to the end of the model).
  type Model = { attrs: Map<string, string>; refs: Map<string, string>[] };
  const models = new Map<string, Model>();
  for (const m of xml.matchAll(/<swModel\b([^>]*?)(\/?)>/g)) {
    const model: Model = { attrs: attrs(m[0]), refs: [] };
    if (!m[2]) {
      const end = xml.indexOf("</swModel>", m.index);
      const body = xml.slice(m.index + m[0].length, end < 0 ? undefined : end);
      for (const r of body.matchAll(/<swReference\b[^>]*>/g)) model.refs.push(attrs(r[0]));
    }
    models.set(model.attrs.get("id") ?? "", model);
  }
  if (!models.size) throw new Error("The assembly lists no components");
  // The top model: the one no component places.
  const placed = new Set([...models.values()].flatMap((m) => m.refs.map((r) => r.get("swModelRef"))));
  const top = [...models.values()].find((m) => m.refs.length && !placed.has(m.attrs.get("id")));
  if (!top) throw new Error("The assembly lists no components");
  const boxOf = (m: Model | undefined) => {
    const b = numbers(m?.attrs.get("swBoundingBox"));
    return b.length === 6 && b.every(Number.isFinite) ? b : undefined;
  };
  // The models from the top down to the one being read: a model that holds itself, directly or further down, is not
  // opened again. A file that names the same sub-assembly over and over cannot grow the tree without end either.
  const onPath = new Set<Model>([top]);
  let count = 0;
  const components = (m: Model): SwComponent[] =>
    m.refs.map((r) => {
      if (++count > MAX_COMPONENTS) throw new Error(`The assembly holds more than ${MAX_COMPONENTS.toLocaleString("en-US")} components. Mill opens assemblies up to that size`);
      const model = models.get(r.get("swModelRef") ?? "");
      const file = files.get(model?.attrs.get("swFileRef") ?? "");
      const path = file?.path ?? "";
      const t = numbers(r.get("swTransform"));
      let sub: SwComponent[] = [];
      if (model && model.refs.length && !onPath.has(model) && onPath.size < 64) {
        onPath.add(model);
        sub = components(model);
        onPath.delete(model);
      }
      const box = boxOf(model);
      return {
        name: `${r.get("swName") ?? r.get("swComponentName") ?? "Component"}<${r.get("swReferenceNumber") ?? "1"}>`,
        file: path.split(/[\\/]/).pop() ?? "",
        path,
        kind: file?.kind ?? (sub.length ? "assembly" : "part"),
        configuration: r.get("swConfigurationName") ?? model?.attrs.get("swConfigurationName") ?? "",
        suppressed: /^yes$/i.test(r.get("swSuppressed") ?? ""),
        hidden: /^yes$/i.test(r.get("swHidden") ?? ""),
        virtual: /^yes$/i.test(r.get("swIsVirtualComponent") ?? ""),
        matrix: t.length === 16 && t.every(Number.isFinite) ? t : [...IDENTITY],
        ...(box ? { box } : {}),
        children: sub,
      };
    });
  const box = boxOf(top);
  return { components: components(top), ...(box ? { box } : {}) };
}

/** The component tree of a SolidWorks assembly file. */
export function readAssembly(bytes: Uint8Array): SwAssembly {
  const xml = readStream(bytes, "swXmlContents/COMPINSTANCETREE");
  if (!xml) throw new Error("The file holds no list of components that Mill can read. Mill reads assemblies saved by SolidWorks 2015 or later");
  return parseComponentTree(new TextDecoder().decode(xml));
}

/** a then b, for matrices that take column vectors, stored by columns: the matrix of b(a(p)). */
function then(a: number[], b: number[]): number[] {
  const r = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let row = 0; row < 4; row++) for (let k = 0; k < 4; k++) r[c * 4 + row] += b[k * 4 + row] * a[c * 4 + k];
  return r;
}

/** The rotation of a matrix stored by columns, as a unit quaternion [x, y, z, w]. */
export function quatOfColumns(m: number[]): Quat {
  // Element (row i, column j) is m[j * 4 + i].
  const e = (i: number, j: number) => m[j * 4 + i];
  const t = e(0, 0) + e(1, 1) + e(2, 2);
  let q: Quat;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    q = [(e(2, 1) - e(1, 2)) / s, (e(0, 2) - e(2, 0)) / s, (e(1, 0) - e(0, 1)) / s, s / 4];
  } else if (e(0, 0) > e(1, 1) && e(0, 0) > e(2, 2)) {
    const s = Math.sqrt(1 + e(0, 0) - e(1, 1) - e(2, 2)) * 2;
    q = [s / 4, (e(0, 1) + e(1, 0)) / s, (e(0, 2) + e(2, 0)) / s, (e(2, 1) - e(1, 2)) / s];
  } else if (e(1, 1) > e(2, 2)) {
    const s = Math.sqrt(1 + e(1, 1) - e(0, 0) - e(2, 2)) * 2;
    q = [(e(0, 1) + e(1, 0)) / s, s / 4, (e(1, 2) + e(2, 1)) / s, (e(0, 2) - e(2, 0)) / s];
  } else {
    const s = Math.sqrt(1 + e(2, 2) - e(0, 0) - e(1, 1)) * 2;
    q = [(e(0, 2) + e(2, 0)) / s, (e(1, 2) + e(2, 1)) / s, s / 4, (e(1, 0) - e(0, 1)) / s];
  }
  const n = Math.hypot(...q) || 1;
  const u = q.map((v) => v / n);
  // One sign for one rotation, so that equal turns compare equal.
  return (u[3] < 0 ? u.map((v) => -v) : u) as Quat;
}

/**
 * Every part the assembly places, in the frame of the top assembly, in millimeters. A suppressed component is left
 * out with everything inside it; a component inside a hidden sub-assembly is hidden.
 */
export function placements(asm: SwAssembly): SwPlacement[] {
  const out: SwPlacement[] = [];
  const walk = (list: SwComponent[], frame: number[], within: SwComponent[], hidden: boolean) => {
    for (const c of list) {
      if (c.suppressed) continue;
      const m = then(c.matrix, frame);
      if (c.kind === "assembly" && c.children.length) {
        walk(c.children, m, [...within, c], hidden || c.hidden);
        continue;
      }
      // Meters to millimeters; a scale other than 1 (the last number) divides the whole.
      const w = m[15] || 1;
      const mm = m.map((v, k) => (k >= 12 && k < 15 ? (v / w) * 1000 : k < 12 ? v : 1));
      const pos = [mm[12], mm[13], mm[14]] as V3;
      out.push({ component: c, pos, quat: quatOfColumns(mm), matrix: mm, within, hidden: hidden || c.hidden });
    }
  };
  walk(asm.components, IDENTITY, [], false);
  return out;
}

/** A file name compared without regard to case or to how accented letters are written (macOS stores é as e and an accent). */
export const fileKey = (name: string): string => name.normalize("NFC").toLowerCase();

/** The part files the assembly needs, once each, in the order they are first placed. */
export function partFiles(list: SwPlacement[]): string[] {
  const seen = new Map<string, string>();
  for (const p of list) if (!p.component.virtual && !seen.has(fileKey(p.component.file))) seen.set(fileKey(p.component.file), p.component.file);
  return [...seen.values()];
}

/** Text added before and after the name of a file (the extension stays last). */
export type Affix = [before: string, after: string];

/**
 * The texts that a copy of the design may have added to the name of each file, read from the name of the assembly
 * file. A tool that copies a design (Pack and Go in SolidWorks, Copy Design in a vault) can put the same text before or
 * after each name, as 20261211_ before VIA000996T-4.SLDPRT, while the assembly still names the files as they were. A
 * text added before a name ends at a _, -, . or space; one added after starts at such a mark. The longest come first.
 */
export function copyAffixes(asmName: string): Affix[] {
  const stem = asmName.replace(/\.[^.]+$/, "");
  const mark = (c: string) => /[_\-. ]/.test(c);
  const before: Affix[] = [];
  const after: Affix[] = [];
  for (let k = stem.length - 1; k >= 1; k--) if (mark(stem[k - 1])) before.push([stem.slice(0, k), ""]);
  for (let k = 1; k < stem.length; k++) if (mark(stem[k])) after.push(["", stem.slice(k)]);
  return [...before, ...after].slice(0, 16);
}

/** A file name with an affix added: the before text, the name, the after text, then the extension. */
export function withAffix(file: string, [before, after]: Affix): string {
  const dot = file.lastIndexOf(".");
  return dot > 0 ? before + file.slice(0, dot) + after + file.slice(dot) : before + file + after;
}

/**
 * Where each part file is: under the name the assembly gives, else under that name with the affix of a copied design
 * (copyAffixes) that finds the most of the files not found by name. A name with an affix that the assembly itself
 * gives to another file is not taken. `found` gives the file under a name, or null. `affix` is the affix used, when it
 * found a file.
 */
export function locateParts<T>(asmName: string, files: string[], found: (name: string) => T | null): { at: (T | null)[]; affix?: Affix } {
  const at = files.map((f) => found(f));
  const named = new Set(files.map(fileKey));
  const renamed = (f: string, a: Affix) => {
    const n = withAffix(f, a);
    return named.has(fileKey(n)) ? null : found(n);
  };
  let affix: Affix | undefined;
  let most = 0;
  if (at.some((x) => x === null))
    for (const a of copyAffixes(asmName)) {
      const n = files.filter((f, k) => at[k] === null && renamed(f, a) !== null).length;
      if (n > most) [affix, most] = [a, n];
    }
  if (affix) files.forEach((f, k) => (at[k] ??= renamed(f, affix!)));
  return { at, ...(affix ? { affix } : {}) };
}
