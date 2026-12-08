// Configurations of a part: named variants, such as a bracket in a short and a long version. Each configuration
// holds the expression of every parameter and the set of suppressed features. The document itself always holds the
// configuration in use: switching writes the values of the configuration into the parameters and the features, and
// every edit is copied back into the configuration in use (syncConfig). A parameter or feature added later takes its
// value from the document in every configuration that does not name it. Pure module: no DOM.
import { newId } from "./model.ts";
import { applyParams, hasExprs } from "./params.ts";
import type { PartConfig, PartDocument } from "./model.ts";

/** The values of the document now, as a configuration holds them. */
export function snapshot(doc: PartDocument): Pick<PartConfig, "params" | "suppressed"> {
  const params: Record<string, string> = {};
  for (const p of doc.params ?? []) params[p.name] = p.expr;
  return { params, suppressed: doc.features.filter((f) => f.suppressed).map((f) => f.id) };
}

/** The configuration in use, if any. */
export const activeConfig = (doc: PartDocument): PartConfig | undefined => doc.configs?.find((c) => c.id === doc.config);

/** Copy the values of the document into the configuration in use. Call after every edit. */
export function syncConfig(doc: PartDocument): void {
  const c = activeConfig(doc);
  if (c) Object.assign(c, snapshot(doc));
}

/** Write the values of a configuration into the document and make the configuration the one in use. */
export function useConfig(doc: PartDocument, id: string): boolean {
  const c = doc.configs?.find((q) => q.id === id);
  if (!c) return false;
  syncConfig(doc);
  if (doc.params) doc.params = doc.params.map((p) => (c.params[p.name] !== undefined ? { ...p, expr: c.params[p.name] } : p));
  const off = new Set(c.suppressed);
  for (const f of doc.features) {
    if (off.has(f.id)) f.suppressed = true;
    else delete f.suppressed;
  }
  doc.config = c.id;
  // The numbers behind expressions follow the parameters.
  if (doc.params?.length || hasExprs(doc)) applyParams(doc);
  return true;
}

/** The next free name "Configuration N". */
function freeName(doc: PartDocument): string {
  let n = (doc.configs?.length ?? 0) + 1;
  while (doc.configs?.some((c) => c.name.toLowerCase() === `configuration ${n}`)) n++;
  return `Configuration ${n}`;
}

/**
 * A new configuration holding the values in use, which becomes the one in use. The first one added to a part
 * with none also keeps the values as they were under the name Default.
 */
export function addConfig(doc: PartDocument, name?: string): PartConfig {
  syncConfig(doc);
  if (!doc.configs?.length) {
    const first: PartConfig = { id: newId("cf"), name: "Default", ...snapshot(doc) };
    doc.configs = [first];
  }
  const c: PartConfig = { id: newId("cf"), name: name?.trim() || freeName(doc), ...snapshot(doc) };
  doc.configs = [...doc.configs!, c];
  doc.config = c.id;
  return c;
}

/** Remove a configuration. If it was in use, the first left takes its place; with none left the part has none. */
export function removeConfig(doc: PartDocument, id: string): void {
  if (!doc.configs) return;
  doc.configs = doc.configs.filter((c) => c.id !== id);
  if (!doc.configs.length) {
    delete doc.configs;
    delete doc.config;
  } else if (doc.config === id) {
    doc.config = undefined;
    useConfig(doc, doc.configs[0].id);
  }
}

/** A copy of the document with another configuration in use (the document given is left as it is). */
export function withConfig(doc: PartDocument, id: string): PartDocument {
  const copy = JSON.parse(JSON.stringify(doc)) as PartDocument;
  useConfig(copy, id);
  return copy;
}
