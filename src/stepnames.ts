// Part names from the text of a STEP file. The kernel reads the solids of a STEP file but not the names of the
// products they belong to, so the names are read here from the records of the file, with the number of faces of
// each solid and the number of times its product is placed. Those two numbers match a name to a solid.
// Pure module: text in, names out.

export interface StepSolid {
  /** The product (part) the solid belongs to. */
  product: string;
  /** The name of the solid itself (often the name of its last feature). */
  solid: string;
  faces: number;
  /** How many times the product is placed in assemblies of the file (1 if never placed as a component). */
  uses: number;
  /** The color of the solid as "#rrggbb", where the file gives one (read through XCAF only). */
  color?: string;
}

/** Text of a STEP string: doubled quotes and the \X2\....\X0\ and \X\.. escapes for other alphabets. */
function decode(raw: string): string {
  return raw
    .replace(/''/g, "'")
    .replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\/g, (_m, hex: string) => (hex.match(/.{4}/g) ?? []).map((c) => String.fromCharCode(parseInt(c, 16))).join(""))
    .replace(/\\X\\([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\S\\(.)/g, (_m, c: string) => String.fromCharCode(c.charCodeAt(0) + 128));
}

interface Rec {
  type: string;
  refs: number[];
  text: string;
}

const WANTED = new Set([
  "PRODUCT",
  "PRODUCT_DEFINITION_FORMATION",
  "PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE",
  "PRODUCT_DEFINITION",
  "PRODUCT_DEFINITION_SHAPE",
  "SHAPE_DEFINITION_REPRESENTATION",
  "SHAPE_REPRESENTATION_RELATIONSHIP",
  "SHAPE_REPRESENTATION",
  "ADVANCED_BREP_SHAPE_REPRESENTATION",
  "MANIFOLD_SOLID_BREP",
  "BREP_WITH_VOIDS",
  "CLOSED_SHELL",
  "ORIENTED_CLOSED_SHELL",
  "NEXT_ASSEMBLY_USAGE_OCCURRENCE",
]);

/** The records of the wanted kinds, by id. Strings are kept apart from the references while scanning. */
function records(text: string): Map<number, Rec> {
  return stepRecords(text, new Map());
}

/** The records of the kinds wanted for names, from the file as one text or from one piece at a time. */
export type StepRecords = Map<number, Rec>;

/**
 * Adds the wanted records in `text` to `out`. A file too large for one text is read in pieces that each end at
 * the end of a record (see `recordPieces`), with the same map passed each time.
 */
export function stepRecords(text: string, out: StepRecords): StepRecords {
  const re = /#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (!WANTED.has(m[2])) continue;
    // Read to the semicolon that ends the record, skipping over quoted strings.
    let i = re.lastIndex;
    let first: string | null = null;
    const refs: number[] = [];
    while (i < text.length && text[i] !== ";") {
      const c = text[i];
      if (c === "'") {
        let j = i + 1;
        while (j < text.length && !(text[j] === "'" && text[j + 1] !== "'")) j += text[j] === "'" ? 2 : 1;
        if (first === null) first = text.slice(i + 1, j);
        i = j + 1;
      } else if (c === "#") {
        let j = i + 1;
        while (j < text.length && text[j] >= "0" && text[j] <= "9") j++;
        refs.push(Number(text.slice(i + 1, j)));
        i = j;
      } else i++;
    }
    out.set(Number(m[1]), { type: m[2], refs, text: decode(first ?? "") });
    re.lastIndex = i;
  }
  return out;
}

/** Every solid of a STEP file with the name of its product. Returns [] for a file without product records. */
export function stepSolids(text: string | StepRecords): StepSolid[] {
  const recs = typeof text === "string" ? records(text) : text;
  const of = (id: number | undefined, ...types: string[]): Rec | undefined => {
    const r = id === undefined ? undefined : recs.get(id);
    return r && types.includes(r.type) ? r : undefined;
  };
  // Product definition of each representation, and links between representations of one shape.
  const defOfRep = new Map<number, number>();
  const linked = new Map<number, number[]>();
  const uses = new Map<number, number>();
  for (const [, r] of recs) {
    if (r.type === "SHAPE_DEFINITION_REPRESENTATION") {
      const pds = of(r.refs[0], "PRODUCT_DEFINITION_SHAPE");
      const pd = pds && of(pds.refs[0], "PRODUCT_DEFINITION") ? pds.refs[0] : undefined;
      if (pd !== undefined && r.refs[1] !== undefined) defOfRep.set(r.refs[1], pd);
    } else if (r.type === "SHAPE_REPRESENTATION_RELATIONSHIP" && r.refs.length >= 2) {
      const [a, b] = r.refs;
      linked.set(a, [...(linked.get(a) ?? []), b]);
      linked.set(b, [...(linked.get(b) ?? []), a]);
    } else if (r.type === "NEXT_ASSEMBLY_USAGE_OCCURRENCE" && r.refs.length >= 2) {
      uses.set(r.refs[1], (uses.get(r.refs[1]) ?? 0) + 1);
    }
  }
  const productOf = (pd: number): string => {
    const def = of(pd, "PRODUCT_DEFINITION");
    const form = def && of(def.refs[0], "PRODUCT_DEFINITION_FORMATION", "PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE");
    return (form && of(form.refs[0], "PRODUCT")?.text) || "";
  };
  const out: StepSolid[] = [];
  for (const [id, r] of recs) {
    if (r.type !== "ADVANCED_BREP_SHAPE_REPRESENTATION" && r.type !== "SHAPE_REPRESENTATION") continue;
    const solids = r.refs.map((ref) => of(ref, "MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS")).filter((s): s is Rec => !!s);
    if (!solids.length) continue;
    const pd = defOfRep.get(id) ?? (linked.get(id) ?? []).map((other) => defOfRep.get(other)).find((v) => v !== undefined);
    if (pd === undefined) continue;
    for (const s of solids) {
      const shell = of(s.refs[0], "CLOSED_SHELL", "ORIENTED_CLOSED_SHELL");
      const closed = shell?.type === "ORIENTED_CLOSED_SHELL" ? of(shell.refs[0], "CLOSED_SHELL") : shell;
      out.push({ product: productOf(pd), solid: s.text, faces: closed?.refs.length ?? 0, uses: Math.max(1, uses.get(pd) ?? 0) });
    }
  }
  return out;
}

/** SolidWorks writes a part as "Name_Default<As Machined>": the configuration tail is dropped for display. */
const tidy = (name: string): string => name.replace(/_Default(<[^>]*>)?$/, "").replace(/:\d+$/, "").trim(); // also the ":2" of a placement name written by Mill

/**
 * A name for each solid the kernel found, given its number of faces and the number of places the solid is used.
 * A solid gets the name of its product when exactly one product fits; solids of one product that has several
 * solids are numbered. Returns null where no name can be settled.
 */
export function nameSolids(found: StepSolid[], solids: { faces: number; uses: number }[]): (string | null)[] {
  const picks = solids.map((s) => {
    const fit = found.filter((f) => f.faces === s.faces && f.uses === s.uses);
    const names = new Set(fit.map((f) => f.product).filter(Boolean));
    return names.size === 1 ? [...names][0] : null;
  });
  // Number the solids that share one product ("Frame 1", "Frame 2").
  const total = new Map<string, number>();
  for (const p of picks) if (p) total.set(p, (total.get(p) ?? 0) + 1);
  const seen = new Map<string, number>();
  return picks.map((p) => {
    if (!p) return null;
    const base = tidy(p) || p;
    if (total.get(p) === 1) return base;
    const n = (seen.get(p) ?? 0) + 1;
    seen.set(p, n);
    return `${base} body ${n}`;
  });
}

// ---------- sub-assemblies ----------

/** A product of a STEP file: its name, the products placed inside it (in the order of the file), and the number of faces of each of its own solids. */
export interface StepNode {
  name: string;
  children: StepNode[];
  faces: number[];
}

/** The product tree of a STEP file: the top assembly with its components, each of which may be an assembly again. Null if the file has no assembly records. */
export function stepTree(text: string | StepRecords): StepNode | null {
  const recs = typeof text === "string" ? records(text) : text;
  const of = (id: number | undefined, ...types: string[]): Rec | undefined => {
    const r = id === undefined ? undefined : recs.get(id);
    return r && types.includes(r.type) ? r : undefined;
  };
  const defOfRep = new Map<number, number>();
  const linked = new Map<number, number[]>();
  const placed = new Map<number, number[]>(); // product definition -> the definitions placed inside it
  const isPlaced = new Set<number>();
  for (const [, r] of recs) {
    if (r.type === "SHAPE_DEFINITION_REPRESENTATION") {
      const pds = of(r.refs[0], "PRODUCT_DEFINITION_SHAPE");
      const pd = pds && of(pds.refs[0], "PRODUCT_DEFINITION") ? pds.refs[0] : undefined;
      if (pd !== undefined && r.refs[1] !== undefined) defOfRep.set(r.refs[1], pd);
    } else if (r.type === "SHAPE_REPRESENTATION_RELATIONSHIP" && r.refs.length >= 2) {
      const [a, b] = r.refs;
      linked.set(a, [...(linked.get(a) ?? []), b]);
      linked.set(b, [...(linked.get(b) ?? []), a]);
    } else if (r.type === "NEXT_ASSEMBLY_USAGE_OCCURRENCE" && r.refs.length >= 2) {
      const [whole, piece] = r.refs;
      if (!placed.has(whole)) placed.set(whole, []);
      placed.get(whole)!.push(piece);
      isPlaced.add(piece);
    }
  }
  if (!placed.size) return null;
  // The solids of each product definition, as face counts.
  const facesOf = new Map<number, number[]>();
  for (const [id, r] of recs) {
    if (r.type !== "ADVANCED_BREP_SHAPE_REPRESENTATION" && r.type !== "SHAPE_REPRESENTATION") continue;
    const solids = r.refs.map((ref) => of(ref, "MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS")).filter((q): q is Rec => !!q);
    if (!solids.length) continue;
    const pd = defOfRep.get(id) ?? (linked.get(id) ?? []).map((other) => defOfRep.get(other)).find((v) => v !== undefined);
    if (pd === undefined) continue;
    for (const q of solids) {
      const shell = of(q.refs[0], "CLOSED_SHELL", "ORIENTED_CLOSED_SHELL");
      const closed = shell?.type === "ORIENTED_CLOSED_SHELL" ? of(shell.refs[0], "CLOSED_SHELL") : shell;
      if (!facesOf.has(pd)) facesOf.set(pd, []);
      facesOf.get(pd)!.push(closed?.refs.length ?? 0);
    }
  }
  const nameOf = (pd: number): string => {
    const def = of(pd, "PRODUCT_DEFINITION");
    const form = def && of(def.refs[0], "PRODUCT_DEFINITION_FORMATION", "PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE");
    return tidy((form && of(form.refs[0], "PRODUCT")?.text) || "");
  };
  // One node per product definition: a sub-assembly used many times is one node, shared.
  const nodes = new Map<number, StepNode>();
  const build = (pd: number, above: Set<number>): StepNode => {
    const have = nodes.get(pd);
    if (have) return have;
    const node: StepNode = { name: nameOf(pd), children: [], faces: facesOf.get(pd) ?? [] };
    nodes.set(pd, node);
    above.add(pd);
    for (const piece of placed.get(pd) ?? []) if (!above.has(piece)) node.children.push(build(piece, above)); // a file that places a product inside itself is cut there
    above.delete(pd);
    return node;
  };
  // The top assembly: a definition that places others and is itself placed nowhere. With several, the largest.
  const size = (n: StepNode, seen = new Set<StepNode>()): number => (seen.has(n) ? 0 : (seen.add(n), 1 + n.children.reduce((a, c) => a + size(c, seen), 0)));
  const tops = [...placed.keys()].filter((pd) => !isPlaced.has(pd)).map((pd) => build(pd, new Set()));
  return tops.sort((a, b) => size(b) - size(a))[0] ?? null;
}

/** How the compounds of a shape nest, as the kernel reports them (see the kernel operation `nesting`). */
export interface Nesting {
  /** For each compound, its parent compound; -1 for the shape itself (compound 0). */
  parents: number[];
  /** For each compound, its direct members in order: a compound (its index, 1 or more), a solid (minus one minus its index), or 0 for anything else. */
  members: number[][];
}

export interface SolidGroups {
  /** The sub-assemblies, outermost first: a name, and the group that holds the group (null at the top). */
  groups: { name: string; parent: number | null }[];
  /** For each solid, the group that holds it directly (null: the solid stands at the top of the assembly). */
  of: (number | null)[];
  /** For each solid, the name of its product where the file and the shape could be matched; otherwise null. */
  names: (string | null)[];
}

/**
 * The sub-assemblies of a file read from another program. The kernel gives the nesting of the shape; the text of
 * the file gives the names. The two are matched from the top down, member by member: a level is named only if
 * the members of the shape and the components of the product agree in number and in kind (a sub-assembly against a
 * sub-assembly with as many members, a solid against a part). A compound that
 * holds at least two solids becomes a group; where no name could be matched the group is called "Group n".
 */
export function groupSolids(nesting: Nesting, tree: StepNode | null, solidFaces: number[]): SolidGroups {
  const out: SolidGroups = { groups: [], of: solidFaces.map(() => null), names: solidFaces.map(() => null) };
  if (!nesting.members.length) return out;
  const below = nesting.members.map(() => -1);
  const solidsBelow = (c: number): number => {
    if (below[c] < 0) below[c] = nesting.members[c].reduce((a, m) => a + (m > 0 ? solidsBelow(m) : m < 0 ? 1 : 0), 0);
    return below[c];
  };
  // The kind must agree: a compound against a sub-assembly with as many members (or a part of several solids), a solid against a part.
  const fits = (member: number, node: StepNode): boolean => {
    if (member > 0) return node.children.length ? nesting.members[member].length === node.children.length : true;
    return member < 0 && !node.children.length;
  };
  // The face counts need not agree (the kernel may split a face that the file stores whole): they only settle the order.
  const sameFaces = (member: number, node: StepNode): boolean => member < 0 && node.faces.length === 1 && node.faces[0] === solidFaces[-member - 1];
  let unnamed = 0;
  const walk = (c: number, node: StepNode | null, group: number | null): void => {
    const members = nesting.members[c];
    // The components that stand for the members: in the order of the file, or in the reverse order, whichever agrees throughout.
    let pieces: (StepNode | null)[] = members.map(() => null);
    if (node && node.children.length === members.length) {
      const forward = node.children;
      const backward = [...node.children].reverse();
      const ok = (order: StepNode[]) => members.every((m, k) => fits(m, order[k]));
      const score = (order: StepNode[]) => members.filter((m, k) => sameFaces(m, order[k])).length;
      // The kernel keeps the order of the file; the reverse order is taken only if it alone agrees, or agrees better in face counts.
      if (ok(forward) && !(ok(backward) && score(backward) > score(forward))) pieces = forward;
      else if (ok(backward)) pieces = backward;
    }
    members.forEach((m, k) => {
      // A part stored as a compound (one product, one or several solids): every solid inside takes the name of the part.
      const piece = pieces[k] ?? (node && !node.children.length ? node : null);
      if (m < 0) {
        out.of[-m - 1] = group;
        out.names[-m - 1] = piece?.name || null;
      } else if (m > 0) {
        let inside = group;
        if (solidsBelow(m) >= 2) inside = out.groups.push({ name: piece?.name || `Group ${++unnamed}`, parent: group }) - 1;
        walk(m, piece, inside);
      }
    });
  };
  walk(0, tree, null);
  return out;
}

// ---------- names, structure and colors from XCAF ----------

/**
 * The products of a STEP file as the XCAF reader of the native kernel reports them: one entry per product, with the
 * products placed inside it (indices, in the order of the file) and, for a product that holds geometry, its solids.
 */
export interface XcafProducts {
  products: { name: string; uses: number; children: number[]; solids: { faces: number; color?: string }[] }[];
  /** The top assembly of the file, or -1 if the file has none. */
  top: number;
}

/**
 * The same records as `stepSolids` and `stepTree` give, from the table of the XCAF reader. The names are those of
 * the products, the face counts are those of the solids the kernel holds (so that they match its solids exactly), and
 * the placements are counted through every level of the assemblies.
 */
export function fromXcaf(x: XcafProducts): { solids: StepSolid[]; tree: StepNode | null } {
  const solids: StepSolid[] = [];
  for (const p of x.products) for (const s of p.solids) solids.push({ product: p.name, solid: "", faces: s.faces, uses: Math.max(1, p.uses), ...(s.color ? { color: s.color } : {}) });
  const nodes = new Map<number, StepNode>();
  const build = (i: number, above: Set<number>): StepNode => {
    const have = nodes.get(i);
    if (have) return have;
    const p = x.products[i];
    const node: StepNode = { name: tidy(p.name), children: [], faces: p.solids.map((s) => s.faces) };
    nodes.set(i, node);
    above.add(i);
    for (const c of p.children) if (!above.has(c)) node.children.push(build(c, above));
    above.delete(i);
    return node;
  };
  return { solids, tree: x.top >= 0 ? build(x.top, new Set()) : null };
}

/**
 * The color of each solid the kernel found, from the colors of the solids of the file with the same number of faces
 * and of placements. A solid has a color only if every solid that fits it has the same one. `names` (from
 * `nameSolids` or the groups) narrows the fit to the products with that name. A file that gives more than half of its
 * solids one color, and no solid another, colors by the default of the program that wrote the file (SolidWorks gives
 * each solid a pale blue-gray): that color tells no part apart, and no solid takes the color. The parts then keep the
 * colors of the palette. More than half is a convention of this program.
 */
export function colorSolids(found: StepSolid[], solids: { faces: number; uses: number }[], names: (string | null)[] = []): (string | undefined)[] {
  const colored = found.filter((f) => f.color);
  if (new Set(colored.map((f) => f.color)).size === 1 && 2 * colored.length > found.length) return solids.map(() => undefined);
  return solids.map((s, k) => {
    let fit = found.filter((f) => f.faces === s.faces && f.uses === s.uses);
    const name = names[k];
    if (name) {
      const byName = fit.filter((f) => name.startsWith(tidy(f.product) || f.product));
      if (byName.length) fit = byName;
    }
    const colors = new Set(fit.map((f) => f.color ?? ""));
    return colors.size === 1 && fit.length ? fit[0].color : undefined;
  });
}
