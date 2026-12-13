// A reader of Parasolid transmit files in the neutral binary form ("PS\0\0"), as SolidWorks stores them.
//
// Translated to TypeScript from sldprt2step (xt/schema.py, xt/reader.py), Copyright the sldprt2step authors, Apache
// License 2.0; see NOTICE and LICENSE-APACHE in this folder. Changes: TypeScript.
//
// The physical layout follows the Parasolid XT Format Reference (chapters 2 and 3):
// * header: "PS\0\0", the modeler string (short length first), the schema string SCH_<modeler>_<schema>_<base>
//   (int length first), the largest number of node types (short), the size of user fields (int);
// * nodes: a 2-byte type; at the first node of a type, the layout of the type (0xff when the same as the base schema,
//   else an edit script against the base layout, or a full definition for a type the base does not know); for a type
//   of variable length, the number of elements (int); the node index; then the fields in order;
// * the end: type 1, then index 0;
// * indices and positive integers: a 2-byte value, index + 1, when small, else a negative remainder and a quotient;
// * null values: int -32764, double -3.14158e13.
// Nothing here interprets the model: step.ts walks the topology.

export const VAR = -1;

export interface Field {
  name: string;
  /** u byte, c char, l logical, n short, w unicode short, d int, f double, i interval (2 f), v vector (3 f),
   *  b box (6 f), h hvec (3 f), p pointer index, t tag (int). */
  kind: string;
  /** Number of elements; VAR for the variable tail, whose count precedes the node index in the stream. */
  n: number;
  ptrClass: number;
}

const F = (name: string, kind: string, n = 1, ptrClass = 0): Field => ({ name, kind, n, ptrClass });

const common = (): Field[] => [F("node_id", "d"), F("attributes_features", "p"), F("owner", "p"), F("next", "p"), F("previous", "p"), F("geometric_owner", "p"), F("sense", "c")];

export const NODE_NAMES: Record<number, string> = {
  10: "ASSEMBLY", 11: "INSTANCE", 12: "BODY", 13: "SHELL", 14: "FACE", 15: "LOOP", 16: "EDGE", 17: "HALFEDGE",
  18: "VERTEX", 19: "REGION", 29: "POINT", 30: "LINE", 31: "CIRCLE", 32: "ELLIPSE", 38: "INTERSECTION", 40: "CHART",
  41: "LIMIT", 45: "BSPLINE_VERTICES", 50: "PLANE", 51: "CYLINDER", 52: "CONE", 53: "SPHERE", 54: "TORUS",
  56: "BLENDED_EDGE", 59: "BLEND_BOUND", 60: "OFFSET_SURF", 67: "SWEPT_SURF", 68: "SPUN_SURF", 70: "LIST",
  74: "POINTER_LIS_BLOCK", 79: "ATT_DEF_ID", 80: "ATTRIB_DEF", 81: "ATTRIBUTE", 82: "INT_VALUES", 83: "REAL_VALUES",
  84: "CHAR_VALUES", 85: "POINT_VALUES", 86: "VECTOR_VALUES", 87: "AXIS_VALUES", 88: "TAG_VALUES",
  89: "DIRECTION_VALUES", 90: "FEATURE", 91: "MEMBER_OF_FEATURE", 98: "UNICODE_VALUES", 99: "FIELD_NAMES",
  100: "TRANSFORM", 101: "WORLD", 102: "KEY", 120: "PE_SURF", 121: "INT_PE_DATA", 122: "EXT_PE_DATA",
  124: "B_SURFACE", 125: "SURFACE_DATA", 126: "NURBS_SURF", 127: "KNOT_MULT", 128: "KNOT_SET", 130: "PE_CURVE",
  133: "TRIMMED_CURVE", 134: "B_CURVE", 135: "CURVE_DATA", 136: "NURBS_CURVE", 137: "SP_CURVE",
  141: "GEOMETRIC_OWNER", 163: "HELIX_SU_FORM", 176: "PART_XMT_BLOCK", 184: "HELIX_CU_FORM", 185: "POLYLINE_DATA",
  189: "PSM_MESH", 190: "INTEGER_TOOTH", 191: "INTEGER_COMB", 192: "VECTOR_TOOTH", 193: "VECTOR_COMB",
  200: "POLYLINE", 201: "MESH", 204: "INTERSECTION_DATA", 205: "OFFSET_VALUES", 206: "MESH_OFFSET_DATA",
  207: "SCHEMA_CHAR_VALUES", 208: "NEW_NODE_MAP", 209: "MOD_NODE_MAP", 210: "NEW_FIELD_MAP", 211: "SCHEMA_DATA",
  212: "OLD_NODE_MAP", 213: "OLD_FIELD_MAP", 220: "REAL_TOOTH", 221: "REAL_COMB", 222: "LATTICE",
  223: "LATTICE_DATA_IRREGULAR", 224: "GRAPH_COMPACT", 229: "TRANSFORM_PRECISION",
};

// Layouts of the base schema (SCH_13006). A type absent here is not in the base schema: the file then carries its
// full definition. Fields added after version 13 come as edits in the file (spec 2.1.2).
const BASE: Record<number, Field[]> = {
  10: [F("highest_node_id", "d"), F("attributes_features", "p"), F("attribute_chains", "p"), F("list", "p"), F("surface", "p"), F("curve", "p"), F("point", "p"), F("key", "p"), F("res_size", "f"), F("res_linear", "f"), F("ref_instance", "p"), F("next", "p"), F("previous", "p"), F("state", "u"), F("owner", "p"), F("type", "u"), F("sub_instance", "p")],
  11: [F("node_id", "d"), F("attributes_features", "p"), F("type", "u"), F("part", "p"), F("transform", "p"), F("assembly", "p"), F("next_in_part", "p"), F("prev_in_part", "p"), F("next_of_part", "p"), F("prev_of_part", "p")],
  12: [F("highest_node_id", "d"), F("attributes_features", "p"), F("attribute_chains", "p"), F("surface", "p"), F("curve", "p"), F("point", "p"), F("key", "p"), F("res_size", "f"), F("res_linear", "f"), F("ref_instance", "p"), F("next", "p"), F("previous", "p"), F("state", "u"), F("owner", "p"), F("body_type", "u"), F("nom_geom_state", "u"), F("shell", "p"), F("boundary_surface", "p"), F("boundary_curve", "p"), F("boundary_point", "p"), F("region", "p"), F("edge", "p"), F("vertex", "p")],
  13: [F("node_id", "d"), F("attributes_features", "p"), F("body", "p"), F("next", "p"), F("face", "p"), F("edge", "p"), F("vertex", "p"), F("region", "p"), F("front_face", "p")],
  14: [F("node_id", "d"), F("attributes_features", "p"), F("tolerance", "f"), F("next", "p"), F("previous", "p"), F("loop", "p"), F("shell", "p"), F("surface", "p"), F("sense", "c"), F("next_on_surface", "p"), F("previous_on_surface", "p"), F("next_front", "p"), F("previous_front", "p"), F("front_shell", "p")],
  15: [F("node_id", "d"), F("attributes_features", "p"), F("halfedge", "p"), F("face", "p"), F("next", "p")],
  16: [F("node_id", "d"), F("attributes_features", "p"), F("tolerance", "f"), F("halfedge", "p"), F("previous", "p"), F("next", "p"), F("curve", "p"), F("next_on_curve", "p"), F("previous_on_curve", "p"), F("owner", "p")],
  17: [F("attributes_features", "p"), F("loop", "p"), F("forward", "p"), F("backward", "p"), F("vertex", "p"), F("other", "p"), F("edge", "p"), F("curve", "p"), F("next_at_vx", "p"), F("sense", "c")],
  18: [F("node_id", "d"), F("attributes_features", "p"), F("halfedge", "p"), F("previous", "p"), F("next", "p"), F("point", "p"), F("tolerance", "f"), F("owner", "p")],
  19: [F("node_id", "d"), F("attributes_features", "p"), F("body", "p"), F("next", "p"), F("previous", "p"), F("shell", "p"), F("type", "c")],
  29: [F("node_id", "d"), F("attributes_features", "p"), F("owner", "p"), F("next", "p"), F("previous", "p"), F("pvec", "v")],
  30: [...common(), F("pvec", "v"), F("direction", "v")],
  31: [...common(), F("center", "v"), F("normal", "v"), F("x_axis", "v"), F("radius", "f")],
  32: [...common(), F("center", "v"), F("normal", "v"), F("x_axis", "v"), F("major_radius", "f"), F("minor_radius", "f")],
  38: [...common(), F("surface", "p", 2), F("chart", "p"), F("start", "p"), F("end", "p")],
  40: [F("base_parameter", "f"), F("base_scale", "f"), F("chart_count", "d"), F("chordal_error", "f"), F("angular_error", "f"), F("parameter_error", "f", 2), F("hvec", "h", VAR)],
  41: [F("type", "c"), F("hvec", "h", VAR)],
  45: [F("vertices", "f", VAR)],
  50: [...common(), F("pvec", "v"), F("normal", "v"), F("x_axis", "v")],
  51: [...common(), F("pvec", "v"), F("axis", "v"), F("radius", "f"), F("x_axis", "v")],
  52: [...common(), F("pvec", "v"), F("axis", "v"), F("radius", "f"), F("sin_half_angle", "f"), F("cos_half_angle", "f"), F("x_axis", "v")],
  53: [...common(), F("center", "v"), F("radius", "f"), F("axis", "v"), F("x_axis", "v")],
  54: [...common(), F("center", "v"), F("axis", "v"), F("major_radius", "f"), F("minor_radius", "f"), F("x_axis", "v")],
  56: [...common(), F("blend_type", "c"), F("surface", "p", 2), F("spine", "p"), F("range", "f", 2), F("thumb_weight", "f", 2), F("boundary", "p", 2), F("start", "p"), F("end", "p")],
  59: [...common(), F("boundary", "n"), F("blend", "p")],
  60: [...common(), F("check", "c"), F("true_offset", "l"), F("surface", "p"), F("offset", "f"), F("scale", "f")],
  67: [...common(), F("section", "p"), F("sweep", "v"), F("scale", "f")],
  68: [...common(), F("profile", "p"), F("base", "v"), F("axis", "v"), F("start", "v"), F("end", "v"), F("start_param", "f"), F("end_param", "f"), F("x_axis", "v"), F("scale", "f")],
  70: [F("node_id", "d"), F("owner", "p"), F("next", "p"), F("previous", "p"), F("list_type", "u"), F("list_length", "d"), F("block_length", "d"), F("size_of_entry", "d"), F("list_block", "p")],
  74: [F("n_entries", "d"), F("next_block", "p"), F("entries", "p", VAR)],
  79: [F("string", "c", VAR)],
  80: [F("next", "p"), F("identifier", "p"), F("type_id", "d"), F("actions", "u", 8), F("field_names", "p"), F("legal_owners", "l", 14), F("fields", "u", VAR)],
  81: [F("node_id", "d"), F("definition", "p"), F("owner", "p"), F("next", "p"), F("previous", "p"), F("next_of_type", "p"), F("previous_of_type", "p"), F("fields", "p", VAR)],
  82: [F("values", "d", VAR)],
  83: [F("values", "f", VAR)],
  84: [F("values", "c", VAR)],
  85: [F("values", "v", VAR)],
  86: [F("values", "v", VAR)],
  87: [F("values", "v", VAR)],
  88: [F("values", "t", VAR)],
  89: [F("values", "v", VAR)],
  90: [F("node_id", "d"), F("attributes_features", "p"), F("owner", "p"), F("next", "p"), F("previous", "p"), F("type", "u"), F("first_member", "p")],
  91: [F("dummy_node_id", "d"), F("owning_feature", "p"), F("owner", "p"), F("next", "p"), F("previous", "p"), F("next_member", "p"), F("previous_member", "p")],
  98: [F("values", "w", VAR)],
  99: [F("names", "p", VAR)],
  100: [F("node_id", "d"), F("owner", "p"), F("next", "p"), F("previous", "p"), F("rotation_matrix", "f", 9), F("translation_vector", "v"), F("scale", "f"), F("flag", "d"), F("perspective_vector", "v")],
  101: [F("assembly", "p"), F("attribute", "p"), F("body", "p"), F("transform", "p"), F("surface", "p"), F("curve", "p"), F("point", "p"), F("alive", "l"), F("attrib_def", "p"), F("highest_id", "d"), F("current_id", "d")],
  102: [F("string", "c", VAR)],
  120: [...common(), F("type", "c"), F("data", "p"), F("tf", "p"), F("internal_geom", "p", VAR)],
  121: [F("geom_type", "d"), F("real_array", "p"), F("int_array", "p")],
  122: [F("key", "p"), F("real_array", "p"), F("int_array", "p")],
  124: [...common(), F("nurbs", "p"), F("data", "p")],
  125: [F("original_uint", "i"), F("original_vint", "i"), F("extended_uint", "i"), F("extended_vint", "i"), F("self_int", "u"), F("original_u_start", "c"), F("original_u_end", "c"), F("original_v_start", "c"), F("original_v_end", "c"), F("extended_u_start", "c"), F("extended_u_end", "c"), F("extended_v_start", "c"), F("extended_v_end", "c"), F("analytic_form_type", "c"), F("swept_form_type", "c"), F("spun_form_type", "c"), F("blend_form_type", "c"), F("analytic_form", "p"), F("swept_form", "p"), F("spun_form", "p"), F("blend_form", "p")],
  126: [F("u_periodic", "l"), F("v_periodic", "l"), F("u_degree", "n"), F("v_degree", "n"), F("n_u_vertices", "d"), F("n_v_vertices", "d"), F("u_knot_type", "u"), F("v_knot_type", "u"), F("n_u_knots", "d"), F("n_v_knots", "d"), F("rational", "l"), F("u_closed", "l"), F("v_closed", "l"), F("surface_form", "u"), F("vertex_dim", "n"), F("bspline_vertices", "p"), F("u_knot_mult", "p"), F("v_knot_mult", "p"), F("u_knots", "p"), F("v_knots", "p")],
  127: [F("mult", "n", VAR)],
  128: [F("knots", "f", VAR)],
  130: [...common(), F("type", "c"), F("data", "p"), F("tf", "p"), F("internal_geom", "p", VAR)],
  133: [...common(), F("basis_curve", "p"), F("point_1", "v"), F("point_2", "v"), F("parm_1", "f"), F("parm_2", "f")],
  134: [...common(), F("nurbs", "p"), F("data", "p")],
  135: [F("self_int", "u"), F("analytic_form", "p")],
  136: [F("degree", "n"), F("n_vertices", "d"), F("vertex_dim", "n"), F("n_knots", "d"), F("knot_type", "u"), F("periodic", "l"), F("closed", "l"), F("rational", "l"), F("curve_form", "u"), F("bspline_vertices", "p"), F("knot_mult", "p"), F("knots", "p")],
  137: [...common(), F("surface", "p"), F("b_curve", "p"), F("original", "p"), F("tolerance_to_original", "f")],
  141: [F("owner", "p"), F("next", "p"), F("previous", "p"), F("shared_geometry", "p")],
  163: [F("axis_pt", "v"), F("axis_dir", "v"), F("hand", "c"), F("turns", "i"), F("pitch", "f"), F("gap", "f"), F("tol", "f")],
  184: [F("axis_pt", "v"), F("axis_dir", "v"), F("point", "v"), F("hand", "c"), F("turns", "i"), F("pitch", "f"), F("tol", "f")],
};

export class XtError extends Error {}

export interface XtNode {
  index: number;
  type: number;
  f: Record<string, any>;
}

export const nodeName = (type: number): string => NODE_NAMES[type] ?? `TYPE_${type}`;

export class XtFile {
  modelerVersion = 0;
  schemaId = "";
  baseSchema = 0;
  partition = false;
  nodes = new Map<number, XtNode>();
  rootIndex = 0;
  layouts = new Map<number, Field[]>();
  schemaLog: string[] = [];
  trailingBytes = 0;

  get(index: number | null | undefined): XtNode | null {
    if (!index) return null;
    return this.nodes.get(index) ?? null;
  }

  deref(node: XtNode | null | undefined, field: string): XtNode | null {
    if (!node) return null;
    return this.get(node.f[field] || 0);
  }

  chain(head: XtNode | null, next: string, limit = 10_000_000): XtNode[] {
    const out: XtNode[] = [];
    const seen = new Set<number>();
    for (let cur = head; cur && !seen.has(cur.index) && out.length < limit; cur = this.deref(cur, next)) {
      seen.add(cur.index);
      out.push(cur);
    }
    return out;
  }
}

class Reader {
  pos = 0;
  private dv: DataView;
  readonly buf: Uint8Array;
  constructor(buf: Uint8Array) {
    this.buf = buf;
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  need(k: number): void {
    if (this.pos + k > this.buf.length) throw new XtError(`truncated stream at offset ${this.pos} (need ${k} bytes)`);
  }
  u8(): number {
    this.need(1);
    return this.buf[this.pos++];
  }
  i16(): number {
    this.need(2);
    const v = this.dv.getInt16(this.pos);
    this.pos += 2;
    return v;
  }
  u16(): number {
    this.need(2);
    const v = this.dv.getUint16(this.pos);
    this.pos += 2;
    return v;
  }
  i32(): number {
    this.need(4);
    const v = this.dv.getInt32(this.pos);
    this.pos += 4;
    return v;
  }
  f64(): number {
    this.need(8);
    const v = this.dv.getFloat64(this.pos);
    this.pos += 8;
    return v;
  }
  f64s(k: number): number[] {
    this.need(8 * k);
    const out = new Array<number>(k);
    for (let i = 0; i < k; i++) out[i] = this.dv.getFloat64(this.pos + 8 * i);
    this.pos += 8 * k;
    return out;
  }
  raw(k: number): Uint8Array {
    this.need(k);
    const v = this.buf.subarray(this.pos, this.pos + k);
    this.pos += k;
    return v;
  }
  /** A node index, or a positive integer (spec 3.3.3). */
  index(): number {
    let r = this.i16();
    let q = 0;
    if (r < 0) {
      q = this.i16();
      r = -r;
    }
    return q * 32767 + r - 1;
  }
  shortString(): string {
    return latin1(this.raw(this.u8()));
  }
}

function latin1(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return s;
}

function readFieldDef(r: Reader): Field {
  const name = r.shortString();
  const ptrClass = r.u16();
  const nElts = r.index();
  let kind = "p";
  if (ptrClass === 0) {
    const t = r.shortString();
    kind = t ? t[t.length - 1] : "d";
  }
  let n = nElts;
  if (nElts === 1) {
    r.u8(); // the transmit code, present for variable-length fields only
    n = VAR;
  } else if (nElts === 0) n = 1;
  return { name, kind, n, ptrClass };
}

const EDIT_OPS = new Set([0x43, 0x44, 0x49, 0x41, 0x5a]); // C D I A Z

function readSchemaInfo(r: Reader, type: number, xt: XtFile): Field[] {
  const first = r.u8();
  const tname = nodeName(type);
  const base = BASE[type];
  if (first === 0xff) {
    if (!base) throw new XtError(`node type ${type} (${tname}) flagged identical to base schema but unknown`);
    xt.schemaLog.push(`${tname}: base`);
    return [...base];
  }
  const nfields = first;
  r.need(1);
  if (base && EDIT_OPS.has(r.buf[r.pos])) {
    const out: Field[] = [];
    let bi = 0;
    const ops: string[] = [];
    for (;;) {
      const op = r.u8();
      if (op === 0x5a) break; // Z
      if (op === 0x43) {
        // C: copy the next base field
        if (bi >= base.length) throw new XtError(`${tname}: edit script copies past end of base layout`);
        out.push(base[bi++]);
        ops.push("C");
      } else if (op === 0x44) {
        // D: drop the next base field
        if (bi >= base.length) throw new XtError(`${tname}: edit script deletes past end of base layout`);
        ops.push(`D(${base[bi++].name})`);
      } else if (op === 0x49 || op === 0x41) {
        // I, A: a new field
        const fld = readFieldDef(r);
        out.push(fld);
        ops.push(`${String.fromCharCode(op)}(${fld.name}:${fld.kind}${fld.n === 1 ? "" : `[${fld.n === VAR ? "var" : fld.n}]`})`);
      } else throw new XtError(`${tname}: bad edit op 0x${op.toString(16).padStart(2, "0")} at offset ${r.pos - 1}`);
    }
    if (out.length !== nfields) throw new XtError(`${tname}: edit script yields ${out.length} fields, header says ${nfields} (${ops.join(" ")})`);
    xt.schemaLog.push(`${tname}: ${ops.join(" ")}`);
    return out;
  }
  // A full definition (a type not in the base schema).
  const name = r.shortString();
  const desc = r.shortString();
  const out: Field[] = [];
  for (let i = 0; i < nfields; i++) out.push(readFieldDef(r));
  xt.schemaLog.push(`${tname}: full def name=${name} desc=${desc} fields=${out.map((f) => f.name).join(",")}`);
  return out;
}

function readValue(r: Reader, fld: Field, count: number): any {
  const k = fld.kind;
  const one = fld.n === 1;
  const many = <T>(f: () => T): T[] => {
    const out: T[] = [];
    for (let i = 0; i < count; i++) out.push(f());
    return out;
  };
  switch (k) {
    case "p":
      return one ? r.index() : many(() => r.index());
    case "d":
    case "t":
      return one ? r.i32() : many(() => r.i32());
    case "f":
      return one ? r.f64() : r.f64s(count);
    case "v":
    case "h":
      return one ? r.f64s(3) : many(() => r.f64s(3));
    case "i":
      return one ? r.f64s(2) : many(() => r.f64s(2));
    case "b":
      return one ? r.f64s(6) : many(() => r.f64s(6));
    case "u":
      return one ? r.u8() : Array.from(r.raw(count));
    case "l":
      return one ? r.u8() !== 0 : Array.from(r.raw(count), (b) => b !== 0);
    case "c":
      return one ? String.fromCharCode(r.u8()) : latin1(r.raw(count));
    case "n":
      return one ? r.i16() : many(() => r.i16());
    case "w":
      return one ? r.u16() : many(() => r.u16());
  }
  throw new XtError(`unknown field kind ${k} for field ${fld.name}`);
}

/** One transmit (a part or a partition) in the neutral binary form, read into its nodes. */
export function readXt(buf: Uint8Array): XtFile {
  const r = new Reader(buf);
  if (latin1(r.raw(2)) !== "PS") throw new XtError("not a binary XT stream (no PS flag)");
  const flag = r.raw(2);
  if (flag[0] !== 0 || flag[1] !== 0) throw new XtError("unsupported XT binary flavor; only neutral binary is supported");
  const xt = new XtFile();
  const modeler = latin1(r.raw(r.i16()));
  xt.partition = modeler.includes("partition");
  const word = modeler.slice(modeler.lastIndexOf(" ") + 1);
  const digits = word.replace(/[^0-9]/g, "");
  xt.modelerVersion = digits ? Number(digits) : 0;
  xt.schemaId = latin1(r.raw(r.i32()));
  const parts = xt.schemaId.split("_");
  if (parts.length >= 4 && parts[0] === "SCH") {
    if (!/^\s*[+-]?\d+\s*$/.test(parts[3])) throw new XtError(`bad base schema in ${xt.schemaId}`);
    xt.baseSchema = Number(parts[3]);
    r.u16(); // the largest number of node types
    if (xt.baseSchema !== 13006) throw new XtError(`unsupported base schema ${xt.baseSchema} (only SCH_13006 embedding is supported)`);
  } else throw new XtError(`XT stream without embedded schema (${xt.schemaId}) is not supported`);
  const usfld = r.i32();
  if (usfld !== 0) throw new XtError(`XT user fields (USFLD_SIZE=${usfld}) are not supported`);
  let first = true;
  for (;;) {
    const type = r.u16();
    if (type === 1) {
      if (r.u16() !== 1) throw new XtError(`bad terminator at offset ${r.pos - 4}`);
      break;
    }
    let layout = xt.layouts.get(type);
    if (!layout) {
      layout = readSchemaInfo(r, type, xt);
      xt.layouts.set(type, layout);
    }
    let count = 0;
    if (layout.length && layout[layout.length - 1].n === VAR) {
      count = r.i32();
      if (count < 0) throw new XtError(`negative variable length at offset ${r.pos - 4}`);
    }
    const idx = r.index();
    const fields: Record<string, any> = {};
    try {
      for (const fld of layout) fields[fld.name] = readValue(r, fld, fld.n === VAR ? count : fld.n);
    } catch (err: any) {
      throw new XtError(`while reading ${nodeName(type)} #${idx}: ${err?.message ?? err}`);
    }
    if (xt.nodes.has(idx)) throw new XtError(`duplicate node index ${idx}`);
    xt.nodes.set(idx, { index: idx, type, f: fields });
    if (first) {
      xt.rootIndex = idx;
      first = false;
    }
  }
  xt.trailingBytes = buf.length - r.pos;
  return xt;
}

/** The bodies of a transmit: the body chain of a WORLD (partition), the body of a part transmit, or the bodies of a part block. */
export function bodiesOf(xt: XtFile): XtNode[] {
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

/** The faces of a body, over all its regions and shells. */
export function faceCount(xt: XtFile, body: XtNode): number {
  let n = 0;
  for (const region of xt.chain(xt.deref(body, "region"), "next")) {
    for (const sh of xt.chain(xt.deref(region, "shell"), "next")) {
      n += xt.chain(xt.deref(sh, "face"), "next").length;
      n += xt.chain(xt.deref(sh, "front_face"), "next_front").length;
    }
  }
  return n;
}
