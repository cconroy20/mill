// Small helpers shared by the interface.

const UNITS: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, '"': 25.4, ft: 304.8, "'": 304.8, mil: 0.0254, thou: 0.0254, um: 0.001, "µm": 0.001 };
const RAD = Math.PI / 180;
/** Functions an expression may call. Angles are in degrees, as everywhere else in the program. */
const FUNCS: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  sin: (a) => Math.sin(a * RAD),
  cos: (a) => Math.cos(a * RAD),
  tan: (a) => Math.tan(a * RAD),
  asin: (v) => Math.asin(v) / RAD,
  acos: (v) => Math.acos(v) / RAD,
  atan: (v) => Math.atan(v) / RAD,
};
/** Names a parameter cannot take: units, functions and constants. */
export const RESERVED = new Set([...Object.keys(UNITS), ...Object.keys(FUNCS), "pi", "e"]);

// ---------- expressions ----------
// A typed value is read by a small parser, never run as code. A unit applies to the number, fraction or
// parenthesis just before it: "1/2 in" is half an inch, "1 1/2 in" an inch and a half, "(t + 2) mm" a sum.
// Quantities written one after another add up: "1 ft 6 in", `3' 2"`. A comma separates the arguments of a
// function and is refused anywhere else, so "1,5" is an error, never 5.

type Tok = { k: "num"; v: number; int: boolean } | { k: "id"; v: string } | { k: "op"; v: string };

/** The tokens of an expression, or null at a character that has no place in one. */
function tokens(text: string): Tok[] | null {
  const out: Tok[] = [];
  const t = text.toLowerCase().replace(/μ/g, "µ"); // the Greek mu typed for the micro sign
  let i = 0;
  while (i < t.length) {
    const c = t[i];
    if (/\s/.test(c)) { i++; continue; }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/.exec(t.slice(i));
    if (num) {
      out.push({ k: "num", v: Number(num[0]), int: /^\d+$/.test(num[0]) });
      i += num[0].length;
      continue;
    }
    const id = /^(?:µm|[a-z_][a-z0-9_]*)/.exec(t.slice(i));
    if (id) {
      out.push({ k: "id", v: id[0] });
      i += id[0].length;
      continue;
    }
    if (t.startsWith("**", i)) { out.push({ k: "op", v: "^" }); i += 2; continue; }
    if ("+-*/^(),\"'".includes(c)) { out.push({ k: "op", v: c }); i++; continue; }
    return null;
  }
  return out;
}

/** What an expression comes to, and whether it names a unit or a value. */
interface Parsed {
  value: number;
  unit: boolean;
  names: string[];
}

function parseExpr(text: string, vars: Record<string, number>): Parsed | null {
  let src = text.trim();
  if (src.startsWith("=")) src = src.slice(1);
  const toks = tokens(src);
  if (!toks || !toks.length) return null;
  const lower = new Map<string, number>();
  for (const [k, v] of Object.entries(vars)) lower.set(k.toLowerCase(), v);
  const names: string[] = [];
  let unit = false;
  let pos = 0;
  const peek = (n = 0): Tok | undefined => toks[pos + n];
  const isOp = (tk: Tok | undefined, v: string) => tk?.k === "op" && tk.v === v;
  const unitOf = (tk: Tok | undefined): number | undefined =>
    tk && (tk.k === "id" || (tk.k === "op" && (tk.v === '"' || tk.v === "'"))) && Object.hasOwn(UNITS, tk.v) ? UNITS[tk.v] : undefined;
  const fail = (): never => { throw new Error("syntax"); };

  /** A number as written: 2, 1/2 or 1 1/2 when a unit follows, 1 1/2 also without one. */
  const literal = (): number => {
    const a = peek() as Extract<Tok, { k: "num" }>;
    const b = peek(1), c = peek(2), d = peek(3);
    // A mixed number: whole number, then a fraction of whole numbers.
    if (a.int && b?.k === "num" && b.int && isOp(c, "/") && d?.k === "num" && d.int) {
      pos += 4;
      return a.v + b.v / d.v;
    }
    // A fraction that a unit follows is one quantity.
    if (isOp(b, "/") && c?.k === "num" && unitOf(d) !== undefined) {
      pos += 3;
      return a.v / c.v;
    }
    pos++;
    return a.v;
  };

  /** A number, a name, a call or a parenthesis, with any unit after it and any quantities that follow it. */
  const postfix = (): number => {
    let v = primary();
    const u = unitOf(peek());
    if (u === undefined) return v;
    pos++;
    unit = true;
    v *= u;
    // Quantities one after another add: 1 ft 6 in.
    while (peek()?.k === "num") {
      const save = pos;
      const w = literal();
      const u2 = unitOf(peek());
      if (u2 === undefined) { pos = save; break; }
      pos++;
      v += w * u2;
    }
    return v;
  };

  const primary = (): number => {
    const tk = peek();
    if (!tk) return fail();
    if (tk.k === "num") return literal();
    if (isOp(tk, "(")) {
      pos++;
      const v = expr();
      if (!isOp(peek(), ")")) fail();
      pos++;
      return v;
    }
    if (tk.k === "id") {
      pos++;
      if (tk.v === "pi") return Math.PI;
      if (lower.has(tk.v)) {
        names.push(tk.v);
        return lower.get(tk.v)!;
      }
      if (Object.hasOwn(FUNCS, tk.v) && isOp(peek(), "(")) {
        pos++;
        const args = [expr()];
        while (isOp(peek(), ",")) { pos++; args.push(expr()); }
        if (!isOp(peek(), ")")) fail();
        pos++;
        return FUNCS[tk.v](...args);
      }
    }
    return fail();
  };

  // A power binds tighter than a sign, so -2^2 is -4; the exponent may carry its own sign, as in 2^-1.
  const power = (): number => {
    const base = postfix();
    if (!isOp(peek(), "^")) return base;
    pos++;
    return base ** unary();
  };
  const unary = (): number => {
    if (isOp(peek(), "-")) { pos++; return -unary(); }
    if (isOp(peek(), "+")) { pos++; return unary(); }
    return power();
  };
  const term = (): number => {
    let v = unary();
    for (;;) {
      if (isOp(peek(), "*")) { pos++; v *= unary(); }
      else if (isOp(peek(), "/")) { pos++; v /= unary(); }
      else return v;
    }
  };
  const expr = (): number => {
    let v = term();
    for (;;) {
      if (isOp(peek(), "+")) { pos++; v += term(); }
      else if (isOp(peek(), "-")) { pos++; v -= term(); }
      else return v;
    }
  };

  try {
    const value = expr();
    if (pos !== toks.length || !Number.isFinite(value)) return null;
    return { value, unit, names };
  } catch {
    return null;
  }
}

/** The names an expression refers to, lowercased, without units, functions and constants. */
export function exprNames(text: string): string[] {
  const toks = tokens(text.trim().replace(/^=/, "")) ?? [];
  return [...new Set(toks.flatMap((tk) => (tk.k === "id" && !RESERVED.has(tk.v) ? [tk.v] : [])))];
}

/**
 * Evaluate a typed dimension: plain numbers, fractions ("1/2", "1 1/2"), arithmetic ("25.4*2", "(10+5)/2"),
 * units ("1in", "2.5 cm", "1/2 in"), functions (sqrt, sin and others, angles in degrees), pi, and named values
 * passed in `vars` (names are matched without regard to case). Returns millimeters (or a bare number), or null
 * if invalid.
 */
export function evalNumber(text: string, vars: Record<string, number> = {}): number | null {
  return parseExpr(text, vars)?.value ?? null;
}

// ---------- display units ----------
// A part is stored in millimeters. The display unit decides how lengths are shown and how a bare number typed
// into a length field is read.

export type LengthUnit = "mm" | "in";
let lengthUnit: LengthUnit = "mm";
export const setLengthUnit = (u: LengthUnit): void => void (lengthUnit = u);
export const getLengthUnit = (): LengthUnit => lengthUnit;

/** A length in millimeters as a number in the display unit (one more decimal for inches). */
export function fmtLen(mm: number, digits = 3): string {
  return lengthUnit === "in" ? fmtNum(mm / 25.4, digits + 1) : fmtNum(mm, digits);
}
/** The same with the unit after the number: "50.8 mm", "2 in". */
export const fmtLenUnit = (mm: number, digits = 3): string => `${fmtLen(mm, digits)} ${lengthUnit}`;
/** A volume in cubic millimeters, in the display unit: "2.4 cm³", "0.146 in³". */
export const fmtVolume = (v: number): string => (lengthUnit === "in" ? `${fmtNum(v / 25.4 ** 3, 3)} in³` : v >= 1000 ? `${fmtNum(v / 1000, 2)} cm³` : `${fmtNum(v, 1)} mm³`);
/** An area in square millimeters, in the display unit. */
export const fmtArea = (a: number): string => (lengthUnit === "in" ? `${fmtNum(a / 25.4 ** 2, 3)} in²` : a >= 10000 ? `${fmtNum(a / 100, 1)} cm²` : `${fmtNum(a, 1)} mm²`);

/**
 * A typed length, in millimeters. A plain number or plain arithmetic ("2", "1/2 + 0.25") is read in the display
 * unit. Text with a unit ("2 in", "12 mm") or with a parameter name ("2 * t") is taken as written, in millimeters.
 */
export function evalLength(text: string, vars: Record<string, number> = {}): number | null {
  const p = parseExpr(text, vars);
  if (!p) return null;
  return lengthUnit === "mm" || p.unit || p.names.length ? p.value : p.value * 25.4;
}

export function fmtNum(v: number, digits = 3): string {
  const s = (Math.abs(v) < 0.5 * Math.pow(10, -digits) ? 0 : v).toFixed(digits);
  return s.includes(".") ? s.replace(/\.?0+$/, "") || "0" : s;
}

export function download(name: string, data: BlobPart, mime: string): void {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, any> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (v === false) {
      if (typeof (el as any)[k] === "boolean") (el as any)[k] = false;
      continue;
    }
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k in el && k !== "list") (el as any)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c);
  }
  return el;
}

/**
 * A text field for a number, read as an expression when the field changes: a length in the display unit (kept in
 * millimeters), or a plain number. Keys typed in the field stay out of the shortcuts of the app, and Enter ends the
 * edit. A value that cannot be read, or that `ok` refuses, marks the field and changes nothing.
 */
export function numberInput(
  value: number,
  set: (v: number) => void,
  opts: { key?: string; length?: boolean; digits?: number; ok?: (v: number) => boolean; class?: string; title?: string } = {},
): HTMLInputElement {
  const digits = opts.digits ?? (opts.length ? 4 : 3);
  const show = opts.length ? fmtLen(value, digits) : fmtNum(value, digits);
  const input = h("input", { type: "text", value: show, spellcheck: false, "data-key": opts.key, class: opts.class, title: opts.title });
  input.addEventListener("keydown", (ev) => {
    ev.stopPropagation();
    if (ev.key === "Enter") input.blur();
  });
  input.addEventListener("change", () => {
    const v = opts.length ? evalLength(input.value) : evalNumber(input.value);
    const bad = v === null || !isFinite(v) || (opts.ok !== undefined && !opts.ok(v));
    input.classList.toggle("bad", bad);
    if (!bad) set(v);
  });
  return input;
}

/** A row of a side panel: the label, the field and the unit after it. */
export function fieldRow(label: string, input: HTMLElement, unit = "", title = ""): HTMLElement {
  return h("div", { class: "field", title: title || undefined }, h("label", {}, label), input, unit ? h("span", { class: "unit" }, unit) : null);
}

const P = (d: string, extra = "") =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;

export const ICONS: Record<string, string> = {
  shapes: P('<path d="M3.5 11.5V5l5-2 5 2v6.5l-5 2z"/><path d="M3.5 5l5 2 5-2M8.500 7v6.500"/><circle cx="16" cy="16.500" r="4.500"/>'),
  hardware: P('<path d="M7 3h10l2 3.5-2 3.5H7L5 6.5z"/><path d="M9.5 10v11M14.5 10v11M9.5 21h5"/><path d="M9.5 13.5l5 1.5M9.5 16.5l5 1.5"/>'),
  sketch: P('<path d="M4 20h4l11-11-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  extrude: P('<path d="M5 14l7 3.5 7-3.5-7-3.5z"/><path d="M5 14v3l7 3.5 7-3.5v-3"/><path d="M12 10V3M9 6l3-3 3 3"/>'),
  cut: P('<path d="M5 8l7 3.5L19 8l-7-3.5z"/><path d="M5 8v8l7 3.5 7-3.5V8"/><path d="M12 12v6M9.5 15.5L12 18l2.5-2.5"/>'),
  revolve: P('<path d="M12 3v18" stroke-dasharray="3 3"/><path d="M15 6c3 .6 5 1.7 5 3s-3.6 3-8 3"/><path d="M15 9.5L12 12l3 2.5"/><path d="M15 16c3 .6 5 1.2 5 2.2"/>'),
  fillet: P('<path d="M4 20V11a7 7 0 0 1 7-7h9"/><path d="M4 20h16V4" stroke-dasharray="2.5 3" opacity=".55"/>'),
  chamfer: P('<path d="M4 20v-9l7-7h9"/><path d="M4 20h16V4" stroke-dasharray="2.5 3" opacity=".55"/>'),
  shell: P('<path d="M4 6h16v13H4z"/><path d="M7.5 6v9.5h9V6"/>'),
  draft: P('<path d="M5 20h14l-3-15H8z"/><path d="M5 20V5M19 20V5" stroke-dasharray="2.5 3" opacity=".55"/>'),
  // The kinds of hole, each in section through the part: a drilled hole, a counterbore, a countersink, a tapped hole and a heat-set insert.
  holeSimple: P('<path d="M3 6h6v11l3 3 3-3V6h6"/>'),
  holeCbore: P('<path d="M3 6h3v5h3v6l3 3 3-3v-6h3V6h3"/>'),
  holeCsink: P('<path d="M3 6h2l4 5v6l3 3 3-3v-6l4-5h2"/>'),
  holeTapped: P('<path d="M3 6h5l2 2-2 2 2 2-2 2 2 2-1 1 3 3 3-3-1-1 2-2-2-2 2-2-2-2 2-2h5"/>'),
  holeInsert: P('<path d="M3 6h4v14h10V6h4"/><path d="M10 6v10h4V6"/><path d="M7 10l3-3M7 14l3-3M7 18l3-3M14 10l3-3M14 14l3-3M14 18l3-3" opacity=".55"/>'),
  hole: P('<circle cx="12" cy="12" r="3.2"/><circle cx="12" cy="12" r="7.5" opacity=".55"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" opacity=".55"/>'),
  pattern: P('<rect x="3.5" y="3.5" width="6" height="6" rx="1"/><rect x="14.5" y="3.5" width="6" height="6" rx="1" opacity=".55"/><rect x="3.5" y="14.5" width="6" height="6" rx="1" opacity=".55"/><rect x="14.5" y="14.5" width="6" height="6" rx="1" opacity=".55"/>'),
  datum: P('<path d="M3 15.5l6-4h12l-6 4z"/><path d="M12 3v18" />'),
  plane: P('<path d="M3 16l6-5h12l-6 5z"/>'),
  axis: P('<path d="M4 20L20 4" /><circle cx="12" cy="12" r="1.6" fill="currentColor"/>'),
  mirror: P('<path d="M12 3v18" stroke-dasharray="3 3"/><path d="M9 7L4 17h5z"/><path d="M15 7l5 10h-5z" opacity=".55"/>'),
  select: P('<path d="M6 3l12 9-5.5 1.2L16 20l-2.5 1-3.2-6.6L6 18z"/>'),
  rect: P('<rect x="4" y="6" width="16" height="12" rx="1"/>'),
  crect: P('<rect x="4" y="6" width="16" height="12" rx="1"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>'),
  circle: P('<circle cx="12" cy="12" r="8"/>'),
  dim: P('<path d="M4 8v8M20 8v8M4 12h16M7 9.5L4 12l3 2.5M17 9.5L20 12l-3 2.5"/>'),
  constrain: P('<rect x="3" y="8.5" width="7.5" height="7" rx="1.4"/><rect x="13.5" y="8.5" width="7.5" height="7" rx="1.4"/><path d="M10.5 12h3"/>'),
  coincident: P('<path d="M3.5 18.5L20.5 5.5"/><circle cx="12" cy="12" r="2.8" fill="currentColor"/>'),
  horizontal: P('<path d="M3 12h18"/><path d="M3 8.5v7M21 8.5v7"/>'),
  vertical: P('<path d="M12 3v18"/><path d="M8.5 3h7M8.5 21h7"/>'),
  parallel: P('<path d="M7 20L13 4M13 20l6-16"/>'),
  perpendicular: P('<path d="M4 20h16M12 20V5"/><path d="M12 15.5h4.5V20"/>'),
  tangent: P('<circle cx="12" cy="9.5" r="5.5"/><path d="M3 15h18"/>'),
  equal: P('<path d="M5 9h14M5 15h14"/>'),
  symmetric: P('<path d="M12 3v18" stroke-dasharray="3 3"/><path d="M9 6.5L4 12l5 5.5z"/><path d="M15 6.5l5 5.5-5 5.5z"/>'),
  midpoint: P('<path d="M3.5 18.5L20.5 5.5"/><path d="M12 6v12" stroke-dasharray="2.5 2.5"/><circle cx="12" cy="12" r="2.4" fill="currentColor"/>'),
  collinear: P('<path d="M3 19L9.5 14M14.5 10L21 5"/><path d="M3 19L21 5" stroke-dasharray="1 3.5"/>'),
  concentric: P('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/>'),
  fix: P('<rect x="6" y="11" width="12" height="9" rx="1.6"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>'),
  ellipse: P('<ellipse cx="12" cy="12" rx="9" ry="5.5"/>'),
  slot: P('<rect x="3" y="8" width="18" height="8" rx="4"/>'),
  text: P('<path d="M5 6V4h14v2M12 4v16M9 20h6"/>'),
  construction: P('<path d="M4 20L20 4" stroke-dasharray="6 3 1.5 3"/><circle cx="4" cy="20" r="1.6"/><circle cx="20" cy="4" r="1.6"/>'),
  path: P('<path d="M4 18l5-11 6 8 5-9"/><circle cx="4" cy="18" r="1.5"/><circle cx="20" cy="6" r="1.5"/>'),
  trim: P('<path d="M4 20L20 4"/><path d="M4 9l11 11" stroke-dasharray="2.5 3"/><circle cx="9.5" cy="14.5" r="1.6"/>'),
  extend: P('<path d="M4 18L13 9"/><path d="M13 9l5-5" stroke-dasharray="2.5 3"/><path d="M15 20L21 2" opacity=".55"/>'),
  split: P('<path d="M3 17L21 7"/><circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/>'),
  project: P('<path d="M5 5h9l5 4v10H5z" opacity=".45"/><path d="M5 19h14" stroke-width="2.4"/><path d="M12 9v6M9.5 12.5L12 15l2.5-2.5"/>'),
  move: P('<path d="M12 3v18M3 12h18"/><path d="M9.5 5.500L12 3l2.5 2.500M9.5 18.500L12 21l2.5-2.500M5.5 9.500L3 12l2.5 2.500M18.5 9.500L21 12l-2.5 2.5"/>'),
  turn: P('<path d="M19.5 12a7.5 7.5 0 1 1-2.6-5.7"/><path d="M17.5 2.500v4h-4"/>'),
  assembly: P('<rect x="3.5" y="12" width="8" height="8" rx="1"/><rect x="12.5" y="4" width="8" height="8" rx="1" opacity=".55"/><path d="M7.5 12V8h5"/>'),
  back: P('<path d="M10 6l-6 6 6 6"/><path d="M4 12h16"/>'),
  prev: P('<path d="M14.5 6l-6 6 6 6"/>'),
  next: P('<path d="M9.5 6l6 6-6 6"/>'),
  list: P('<path d="M8 6h12M8 12h12M8 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01" stroke-width="2.4"/>'),
  info: P('<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><path d="M12 7.7v.01" stroke-width="2.4"/>'),
  mate: P('<rect x="3.5" y="8" width="7" height="8" rx="1"/><rect x="13.5" y="8" width="7" height="8" rx="1" opacity=".55"/><path d="M10.5 12h3M9 4.5l3 2.5 3-2.5M9 19.5l3-2.5 3 2.5"/>'),
  rib: P('<path d="M4 20h16M4 4v16"/><path d="M4 9l11 11" opacity=".55"/><path d="M4 14l6 6"/>'),
  loft: P('<ellipse cx="12" cy="18" rx="8" ry="2.5"/><ellipse cx="12" cy="6" rx="4" ry="1.6"/><path d="M4 18L8 6M20 18L16 6" opacity=".55"/>'),
  sheet: P('<path d="M5 4v12a4 4 0 0 0 4 4h11v-3H9a1 1 0 0 1-1-1V4z"/>'),
  flatview: P('<path d="M3 15h18v3H3z"/><path d="M3 15l4-6h14l-4 6" opacity=".55"/>'),
  edgeflange: P('<path d="M4 17h11a4 4 0 0 0 4-4V4"/><path d="M4 20h11a7 7 0 0 0 7-7V4" opacity=".55"/>'),
  sketchbend: P('<path d="M3 15h7l4-4h7"/><path d="M12 4l-3 14" stroke-dasharray="2 2" opacity=".55"/>'),
  miterflange: P('<path d="M3 20h13a4 4 0 0 0 4-4V3"/><path d="M3 20L10 13" opacity=".55"/><path d="M13 3l7 7" opacity=".55"/>'),
  hem: P('<path d="M4 8h13a3 3 0 0 1 0 6H8"/>'),
  jog: P('<path d="M3 17h7l4-8h7"/>'),
  corner: P('<path d="M4 4v16h16"/><path d="M9 9v6h6" opacity=".55"/>'),
  sheetcut: P('<path d="M3 16l9-5 9 5-9 5z"/><rect x="9" y="13" width="6" height="3" rx="1" opacity=".55"/>'),
  sweep: P('<path d="M4 18c5 0 5-10 10-10h4" opacity=".55"/><circle cx="4.5" cy="18" r="2.5"/><circle cx="18.5" cy="8" r="2.5"/>'),
  helix: P('<path d="M4 5.500c0 2.700 16 2.700 16 5.500S4 13.700 4 16.500s16 2.700 16 5.500"/><path d="M4 5.500c0-2.500 16-2.500 16 0.500M4 11c0 .5 .6 1 1.500 1.400M4 16.500c0 .5 .6 1 1.500 1.400" opacity=".55"/>'),
  thread: P('<rect x="7" y="3" width="10" height="18" rx="1"/><path d="M7 8l10-2M7 12l10-2M7 16l10-2" opacity=".55"/>'),
  measure: P('<path d="M3 16l13-13 5 5-13 13z"/><path d="M7.5 11.5l2 2M10.5 8.5l2 2M13.5 5.5l2 2"/>'),
  pushpull: P('<path d="M4 20h16" opacity=".55"/><rect x="6" y="12" width="12" height="5" rx="1"/><path d="M12 12V3M8.5 6.5L12 3l3.5 3.5"/>'),
  orient: P('<path d="M3 19h18"/><path d="M7 19V9l7-4 4 3v11" opacity=".55"/><path d="M16 4a7 7 0 0 1 4 5M20 9l.6-3.4M20 9l-3.3-.8"/>'),
  poly: P('<path d="M5 19L4 8l8-4 8 6-3 9z"/>'),
  spline: P('<path d="M3.500 17C7 4 11 4 12.500 12S18 20 20.500 7"/><circle cx="3.500" cy="17" r="1.200"/><circle cx="20.500" cy="7" r="1.200"/>'),
  undo: P('<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'),
  redo: P('<path d="M15 14l5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>'),
  eye: P('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  hatch: P('<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12L12 4M4 18L18 4M8 20L20 8M14 20l6-6"/>'),
  lock: P('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  unlock: P('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.500-2"/>'),
  eyeoff: P('<path d="M3 3l18 18"/><path d="M10.6 5.1A10.9 10.9 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.5 6.6C3.6 8.5 2 12 2 12s3.6 7 10 7c1.7 0 3.2-.5 4.5-1.200"/>'),
  trash: P('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  check: P('<path d="M5 12.5l4.5 4.5L19 7.5"/>'),
  palette: P('<path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.2 0 1.9-.8 1.9-1.8 0-.5-.2-.9-.5-1.3s-.5-.8-.5-1.3c0-1 .8-1.7 1.8-1.7h2.2a3.6 3.6 0 0 0 3.6-3.6c0-4.1-3.8-7.3-8.5-7.3z"/><circle cx="7.6" cy="11.2" r="1.1"/><circle cx="10.2" cy="7.6" r="1.1"/><circle cx="14.6" cy="7.6" r="1.1"/>'),
  close: P('<path d="M6 6l12 12M18 6L6 18"/>'),
  plus: P('<path d="M12 5v14M5 12h14"/>'),
  caret: P('<path d="M9 6l6 6-6 6"/>'),
  export: P('<path d="M12 3v12M8 7l4-4 4 4"/><path d="M5 14v6h14v-6"/>'),
  open: P('<path d="M3 7v12h18V9h-9l-2-2z"/>'),
  save: P('<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>'),
  file: P('<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>'),
  warn: P('<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17v.5"/>'),
};

/** Scroll a list just far enough that one of its rows is in view (the list must be the offset parent of the row). */
/**
 * Marks a panel that scrolls with the class "more" while part of the panel lies below its lower edge; the style fades
 * that edge, so a cut-off panel shows that the panel goes on.
 */
export function scrollHint(el: HTMLElement): void {
  let queued = false;
  const check = () => {
    queued = false;
    el.classList.toggle("more", el.scrollHeight - el.scrollTop - el.clientHeight > 4);
  };
  const later = () => {
    if (!queued) requestAnimationFrame(check);
    queued = true;
  };
  el.addEventListener("scroll", later, { passive: true });
  new ResizeObserver(later).observe(el);
  new MutationObserver(later).observe(el, { childList: true, subtree: true });
  later();
}

export function revealRow(list: HTMLElement, row: HTMLElement): void {
  const top = row.offsetTop;
  const bottom = top + row.offsetHeight;
  if (top < list.scrollTop) list.scrollTop = top - 4;
  else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 4;
}

/** The status line at the foot of the window: each part of a hint, split at " · ", in a segment of its own. */
export function setHint(text: string): void {
  document.getElementById("hint")?.replaceChildren(...text.split(" · ").filter(Boolean).map((t) => h("span", {}, t)));
}
