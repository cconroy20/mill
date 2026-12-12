// Named parameters: values with a name ("t = 6", "pitch = 2 * t") that any number field of a feature
// or any sketch dimension can use in an expression. The document always stores the resolved numbers,
// so the engine never sees an expression; `applyParams` writes the numbers again whenever a parameter
// or an expression changes.
import type { PartDocument, Profile } from "./model.ts";
import { solveSketch } from "./sketchdims.ts";
import { evalNumber, exprNames, RESERVED } from "./util.ts";

export interface ParamResult {
  /** Value of each parameter that could be evaluated, by lowercased name. */
  values: Record<string, number>;
  /** Why a parameter could not be evaluated, by index in the list. */
  errors: Record<number, string>;
}

/** Why a name cannot be used for a parameter, or null if the name is fine. */
export function nameProblem(name: string, others: string[] = []): string | null {
  const n = name.trim();
  if (!n) return "A parameter needs a name";
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) return "A name starts with a letter and holds letters, digits and underscores";
  if (RESERVED.has(n.toLowerCase())) return `"${n}" is a unit or a function`;
  if (others.some((o) => o.toLowerCase() === n.toLowerCase())) return `"${n}" is already used`;
  return null;
}

/**
 * Evaluate the parameters. A parameter may use any other parameter, in any order; a parameter that
 * depends on itself, directly or through others, is an error.
 */
export function evalParams(params: { name: string; expr: string }[]): ParamResult {
  const values: Record<string, number> = {};
  const errors: Record<number, string> = {};
  const index = new Map<string, number>();
  params.forEach((p, i) => {
    const prob = nameProblem(p.name, params.slice(0, i).map((q) => q.name));
    if (prob) errors[i] = prob;
    else index.set(p.name.toLowerCase(), i);
  });
  const state = new Map<number, "busy" | "done">();
  const visit = (i: number): boolean => {
    if (state.get(i) === "done") return !(i in errors);
    if (state.get(i) === "busy") {
      errors[i] = "Depends on itself";
      return false;
    }
    if (i in errors) {
      state.set(i, "done");
      return false;
    }
    state.set(i, "busy");
    const p = params[i];
    for (const n of exprNames(p.expr)) {
      const j = index.get(n);
      if (j === undefined) {
        errors[i] = `"${n}" is not a parameter`;
        break;
      }
      if (!visit(j)) {
        errors[i] ??= j === i || errors[j] === "Depends on itself" ? "Depends on itself" : `"${params[j].name}" has no value`;
        break;
      }
    }
    if (!(i in errors)) {
      const v = evalNumber(p.expr, values);
      if (v === null) errors[i] = "Not a valid expression";
      else values[p.name.toLowerCase()] = v;
    }
    state.set(i, "done");
    return !(i in errors);
  };
  params.forEach((_, i) => visit(i));
  return { values, errors };
}

export interface ExprProblem {
  /** Feature id, and for a sketch dimension its id as well. */
  feature: string;
  dim?: string;
  key: string;
  expr: string;
}

/**
 * Write the number of every stored expression into the document: `exprs` on a feature maps a field
 * name to its expression, and a sketch dimension carries `expr` for its value. An expression that
 * cannot be evaluated leaves its number as it was and is returned as a problem.
 */
export function applyParams(doc: PartDocument): { result: ParamResult; problems: ExprProblem[] } {
  const result = evalParams(doc.params ?? []);
  const problems: ExprProblem[] = [];
  for (const f of doc.features) {
    const exprs = (f as { exprs?: Record<string, string> }).exprs;
    if (exprs) {
      for (const [key, expr] of Object.entries(exprs)) {
        const v = evalNumber(expr, result.values);
        if (v === null || typeof (f as any)[key] !== "number") problems.push({ feature: f.id, key, expr });
        else (f as any)[key] = v;
      }
    }
    if (f.type === "sketch") {
      let moved = false;
      for (const d of f.dims ?? []) {
        if (!d.expr) continue;
        const v = evalNumber(d.expr, result.values);
        if (v === null) problems.push({ feature: f.id, dim: d.id, key: "value", expr: d.expr });
        else if (d.value !== v) {
          d.value = v;
          moved = true;
        }
      }
      f.profiles.forEach((p, i) => {
        for (const [key, expr] of Object.entries(p.exprs ?? {})) {
          const v = evalNumber(expr, result.values);
          const have = shapeNumber(p, key);
          if (v === null || have === null) problems.push({ feature: f.id, key: `shape ${i + 1} ${key}`, expr });
          else if (Math.abs(have - v) > 1e-9) {
            setShapeNumber(p, key, v);
            moved = true;
          }
        }
      });
      // A changed number moves the shapes: solve so the dimensions and constraints hold again.
      if (moved) {
        const r = solveSketch(f.profiles, f.dims ?? []);
        r.profiles.forEach((q, i) => Object.assign(f.profiles[i], q));
      }
    }
  }
  return { result, problems };
}

/** The fields of a sketch shape that can hold an expression. */
export const SHAPE_KEYS: Record<Profile["type"], string[]> = {
  rect: ["x", "y", "w", "h", "rot", "cr"],
  circle: ["x", "y", "r", "d"],
  slot: ["x1", "y1", "x2", "y2", "r"],
  path: [],
  poly: [],
  text: ["x", "y", "size", "rot"],
};

/** The number behind a shape field ("d" is the diameter of a circle), or null if the shape has no such field. */
export function shapeNumber(p: Profile, key: string): number | null {
  if (!SHAPE_KEYS[p.type].includes(key)) return null;
  if (p.type === "circle" && key === "d") return 2 * p.r;
  return ((p as unknown as Record<string, number | undefined>)[key] ?? 0) as number;
}

export function setShapeNumber(p: Profile, key: string, v: number): void {
  if (!SHAPE_KEYS[p.type].includes(key)) return;
  if (p.type === "circle" && key === "d") p.r = v / 2;
  else if (p.type === "rect" && key === "rot") p.rot = v || undefined;
  else if (p.type === "rect" && key === "cr") p.cr = v > 0 ? Math.min(v, Math.min(p.w, p.h) / 2) : undefined;
  else (p as unknown as Record<string, number>)[key] = v;
}

/**
 * Drop the expressions of shapes whose number no longer matches (a drag or a constraint moved the number).
 * An expression that cannot be evaluated stays, so the field can show the problem.
 */
export function pruneShapeExprs(profiles: Profile[], vars: Record<string, number>): void {
  for (const p of profiles) {
    if (!p.exprs) continue;
    for (const [key, expr] of Object.entries(p.exprs)) {
      const v = evalNumber(expr, vars);
      const have = shapeNumber(p, key);
      if (have === null || (v !== null && Math.abs(v - have) > 1e-5 * Math.max(1, Math.abs(v)))) delete p.exprs[key];
    }
    if (!Object.keys(p.exprs).length) delete p.exprs;
  }
}

/** True if any feature, sketch dimension or sketch shape of the document holds an expression. */
export function hasExprs(doc: PartDocument): boolean {
  return doc.features.some((f) => f.exprs || (f.type === "sketch" && (f.dims?.some((d) => d.expr) || f.profiles.some((p) => p.exprs))));
}

/** Rename a parameter everywhere an expression uses the name, the configurations not in use included. */
export function renameParam(doc: PartDocument, from: string, to: string): void {
  const re = new RegExp(`(?<![A-Za-z0-9_.])${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_])`, "gi");
  const fix = (s: string) => s.replace(re, to);
  for (const p of doc.params ?? []) p.expr = fix(p.expr);
  // A configuration names each parameter and holds an expression for the parameter, which may use the old name.
  for (const c of doc.configs ?? []) {
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries(c.params)) next[k.toLowerCase() === from.toLowerCase() ? to : k] = fix(v);
    c.params = next;
  }
  for (const f of doc.features) {
    const exprs = (f as { exprs?: Record<string, string> }).exprs;
    if (exprs) for (const k of Object.keys(exprs)) exprs[k] = fix(exprs[k]);
    if (f.type === "sketch") {
      for (const d of f.dims ?? []) if (d.expr) d.expr = fix(d.expr);
      for (const p of f.profiles) if (p.exprs) for (const k of Object.keys(p.exprs)) p.exprs[k] = fix(p.exprs[k]);
    }
  }
}

/** Where a parameter is used: other parameters, feature fields and sketch dimensions. */
export function paramUses(doc: PartDocument, name: string): number {
  const n = name.toLowerCase();
  let count = 0;
  for (const p of doc.params ?? []) if (exprNames(p.expr).includes(n)) count++;
  for (const f of doc.features) {
    for (const e of Object.values((f as { exprs?: Record<string, string> }).exprs ?? {})) if (exprNames(e).includes(n)) count++;
    if (f.type === "sketch") {
      for (const d of f.dims ?? []) if (d.expr && exprNames(d.expr).includes(n)) count++;
      for (const p of f.profiles) for (const e of Object.values(p.exprs ?? {})) if (exprNames(e).includes(n)) count++;
    }
  }
  return count;
}
