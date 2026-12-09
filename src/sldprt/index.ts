// A SolidWorks part file (.SLDPRT) to a STEP file: the exact solid that SolidWorks keeps in the part, read from its
// Parasolid transmit and written as AP214 text, which the STEP import of Mill then reads.
//
// Translated to TypeScript from sldprt2step (step/convert.py and the checks of sldprt2step.py), Copyright the
// sldprt2step authors, Apache License 2.0; see NOTICE and LICENSE-APACHE in this folder. Changes: TypeScript.
//
// The live geometry:
// 1. Every partition transmit is read; the body chain of its WORLD gives the live bodies. The partition with the most
//    faces is taken (SolidWorks keeps an empty first partition next to the real one).
// 2. When no partition holds a solid, the standalone part transmits are taken: this is how SolidWorks stores imported
//    bodies (feature Imported1, bodies Imported1 to N) when the partition is empty. A warning records the fallback.
import { extractTransmits } from "./container.ts";
import type { Transmit } from "./container.ts";
import { readXt, XtError } from "./xt.ts";
import type { XtFile, XtNode } from "./xt.ts";
import { ConvertError, writeStep } from "./step.ts";
import { GeomError } from "./geom.ts";

export interface SldprtResult {
  /** The STEP text. */
  step: string;
  /** Approximations made, and other remarks, in the converter's words. */
  warnings: string[];
  solids: number;
  /** Surface models written for a part with no solid (sheet bodies), else 0. */
  surfaces: number;
  faces: number;
  bodies: string[];
  format: string;
  modelerVersion: number;
}

/**
 * A part file that cannot be converted. `code` is one of no_parasolid_geometry, empty_step, unsupported_surface,
 * unsupported_curve, unsupported_topology, xt_parse_error, convert_failed.
 */
export class SldprtError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** True if the bytes look like a SolidWorks part (an OLE2 file, or a 2015+ file with its section marker). */
export function looksLikeSldprt(bytes: Uint8Array): boolean {
  const ole = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  if (bytes.length >= 8 && ole.every((b, i) => bytes[i] === b)) return true;
  for (let i = 0; i + 6 <= Math.min(bytes.length, 4096); i++) {
    if (bytes[i] === 0x14 && bytes[i + 1] === 0 && bytes[i + 2] === 6 && bytes[i + 3] === 0 && bytes[i + 4] === 8 && bytes[i + 5] === 0) return true;
  }
  return false;
}

function bodiesOf(xt: XtFile): XtNode[] {
  const root = xt.get(xt.rootIndex);
  if (!root) return [];
  if (root.type === 101) return xt.chain(xt.deref(root, "body"), "next"); // WORLD (partition)
  if (root.type === 12) return [root]; // BODY (part transmit)
  if (root.type === 74 || root.type === 176) {
    // a pointer list, or a part block
    const out: XtNode[] = [];
    for (const p of (root.f.entries ?? []) as number[]) {
      const n = xt.get(p);
      if (n && n.type === 12) out.push(n);
    }
    return out;
  }
  return [];
}

function faceCount(xt: XtFile, body: XtNode): number {
  let n = 0;
  for (const region of xt.chain(xt.deref(body, "region"), "next")) {
    for (const sh of xt.chain(xt.deref(region, "shell"), "next")) {
      n += xt.chain(xt.deref(sh, "face"), "next").length;
      n += xt.chain(xt.deref(sh, "front_face"), "next_front").length;
    }
  }
  return n;
}

function parse(t: Transmit): [XtFile | null, string | null] {
  try {
    return [readXt(t.data), null];
  } catch (err: any) {
    if (err instanceof XtError) return [null, err.message];
    throw err;
  }
}

const KINDS: Record<number, string> = { 2: "wire", 3: "sheet", 6: "general" };
const plural = (n: number) => (n === 1 ? "y" : "ies");

function convert(buf: Uint8Array, fileName: string): SldprtResult {
  const ext = extractTransmits(buf);
  if (!ext) throw new ConvertError("no_parasolid_geometry", "no Parasolid transmit found in the file (not a SolidWorks part, or an unsupported storage layout)");
  const warnings: string[] = [];
  const parseErrors: string[] = [];
  // 1. The partitions.
  let best: [number, XtFile, XtNode[], Transmit] | null = null;
  for (const t of ext.transmits.filter((x) => x.kind === "partition")) {
    const [xt, err] = parse(t);
    if (!xt) {
      parseErrors.push(`${t.location}: ${err}`);
      continue;
    }
    const bodies = bodiesOf(xt);
    const faces = bodies.reduce((s, b) => s + faceCount(xt, b), 0);
    if (!best || faces > best[0]) best = [faces, xt, bodies, t];
  }
  const chosen: [XtFile, XtNode, string][] = [];
  let modeler = 0;
  if (best && best[0] > 0) {
    const [, xt, bodies] = best;
    modeler = xt.modelerVersion;
    let solid = bodies.filter((b) => b.f.body_type === 1);
    if (!solid.length) {
      // A part of surfaces only: the sheet bodies are written as surfaces (wire bodies are left out).
      const sheets = bodies.filter((b) => b.f.body_type === 3 && faceCount(xt, b) > 0);
      if (!sheets.length) {
        const kinds = [...new Set(bodies.map((b) => KINDS[b.f.body_type] ?? String(b.f.body_type)))].sort();
        throw new ConvertError("empty_step", `the part's live partition holds ${bodies.length} bod${plural(bodies.length)} but none is a solid or a surface (body types: ${kinds.join(", ")})`);
      }
      warnings.push(`sheet_bodies: no solid; ${sheets.length} sheet bod${plural(sheets.length)} written as surfaces`);
      solid = sheets;
    }
    if (solid.length < bodies.length) {
      const k = bodies.length - solid.length;
      warnings.push(`non_solid_bodies: ${k} non-solid bod${plural(k)} (sheet/wire) skipped`);
    }
    solid.forEach((b, i) => chosen.push([xt, b, solid.length > 1 ? `Body${i + 1}` : "Body"]));
  } else {
    // 2. The standalone part transmits (imported bodies).
    const parts: [XtFile, XtNode, Transmit][] = [];
    for (const t of ext.transmits.filter((x) => x.kind === "part")) {
      const [xt, err] = parse(t);
      if (!xt) {
        parseErrors.push(`${t.location}: ${err}`);
        continue;
      }
      for (const b of bodiesOf(xt)) if (b.f.body_type === 1 && faceCount(xt, b) > 0) parts.push([xt, b, t]);
    }
    if (!parts.length) {
      let detail = best ? "the live partition is empty (no bodies)" : parseErrors.length ? `no partition could be parsed (${parseErrors[0].slice(0, 200)})` : "no partition transmit found";
      if (parseErrors.length && best) detail += `; ${parseErrors.length} transmit(s) failed to parse: ${parseErrors[0].slice(0, 200)}`;
      throw new ConvertError(best ? "empty_step" : "xt_parse_error", `${detail} and no solid feature bodies exist to fall back on`);
    }
    const named = parts.filter(([, , t]) => t.name).map(([, , t]) => t);
    parts.forEach(([xt, b, t], i) => {
      chosen.push([xt, b, t.name || `Body${i + 1}`]);
      modeler = modeler || xt.modelerVersion;
    });
    warnings.push(`imported_bodies: live partition is empty; ${parts.length} solid bod${plural(parts.length)} taken from feature data (${named.slice(0, 16).map((t) => t.name).join(", ") || "unnamed"})`);
  }
  const [text, solids, faces, surfaces] = writeStep(chosen, fileName, warnings);
  if (solids === 0 && surfaces === 0) throw new ConvertError("empty_step", "conversion produced no solids");
  return { step: text, warnings, solids, surfaces, faces, bodies: chosen.map(([, , n]) => n), format: ext.format, modelerVersion: modeler };
}

/** The solid bodies of a SolidWorks part as STEP text, or its surfaces when it has no solid. Throws an SldprtError with a code when that cannot be done. */
export function sldprtToStep(bytes: Uint8Array, fileName = "output.stp"): SldprtResult {
  let res: SldprtResult;
  try {
    res = convert(bytes, fileName);
  } catch (err: any) {
    if (err instanceof SldprtError) throw err;
    if (err instanceof ConvertError) throw new SldprtError(err.code, err.message);
    if (err instanceof XtError) throw new SldprtError("xt_parse_error", err.message);
    if (err instanceof GeomError) throw new SldprtError("convert_failed", `geometry failure: ${err.message}`);
    if (err instanceof RangeError && /call stack/i.test(err.message)) throw new SldprtError("convert_failed", "recursion limit reached while converting");
    throw new SldprtError("convert_failed", `${err?.name ?? "Error"}: ${String(err?.message ?? err).slice(0, 400)}`);
  }
  const solid = res.solids > 0 && (res.step.includes("MANIFOLD_SOLID_BREP") || res.step.includes("BREP_WITH_VOIDS"));
  if (!solid && !(res.surfaces > 0 && res.step.includes("SHELL_BASED_SURFACE_MODEL"))) throw new SldprtError("empty_step", "conversion produced no solid body");
  return res;
}
