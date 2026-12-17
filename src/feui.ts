// The Analyze tool: a study of the part by finite elements. A click on a face gives the face the role chosen in the
// panel: held fixed, loaded or probed for the stress study (fe.ts); held at a temperature, heated or cooled by the air
// for the heat study (feheat.ts). Gravity can act along an axis. With held faces and a heat study, the temperature also
// strains the part. The study runs on a kernel process of its own (fekernel.ts; gmsh meshes the part in the desktop
// app). The panel then shows the displacement, the stress or the temperature in color, with the motion, the tilt and
// the temperature of each probed face. This file holds the interface and has no dependency on the geometry library.
import type { FEStudy, StudyResult } from "./fekernel.ts";
import type { V3 } from "./model.ts";
import { MATERIAL_LIBRARY } from "./materials.ts";
import { fmtNum, h } from "./util.ts";
import type { Viewer } from "./viewer.ts";

export type Role = "hold" | "load" | "probe" | "temp" | "heat" | "cool";
type Gravity = "" | "-z" | "+z" | "-x" | "+x" | "-y" | "+y";
type Show = "displacement" | "stress" | "temperature";

export interface AnalyzeDeps {
  viewer: Viewer;
  host: HTMLElement;
  kernel: {
    feInput(faceIds: number[]): Promise<{ brep: string; places: number[] }>;
    feSolve(study: FEStudy): Promise<StudyResult>;
  };
  /** The part's material, if the part has one. */
  material: () => { name: string; density: number } | null;
  /** The solid as built last: volume (mm³), area (mm²) and box. */
  solid: () => { volume: number; area: number; bbox: { min: V3; max: V3 } | null } | null;
  onChange: () => void;
}

/**
 * The colors of the faces in the study, apart for a red/green color-blind eye (each pair differs by ΔE ≥ 20 under
 * protan and deutan simulation, and from the gray of the part): held navy, loaded vermilion, probed yellow, held at a
 * temperature near-black, heated reddish purple, cooled sky blue.
 */
export const ROLE_COLOR: Record<Role, string> = { hold: "#004c8c", load: "#d55e00", probe: "#e0c000", temp: "#222222", heat: "#cc79a7", cool: "#56b4e9" };

/**
 * Typical Poisson's ratios by family, the first value of the field; the field can be changed. The material library
 * holds no Poisson's ratio, so other families start at 0.3.
 */
const POISSON: Record<string, number> = { Aluminum: 0.33, Steel: 0.29, "Stainless steel": 0.29, Titanium: 0.34, "Copper alloys": 0.34 };

/** The color map of the results: dark navy for the least to pale yellow for the most, with lightness rising throughout. */
const RAMP: [number, number, number][] = [
  [0x1b, 0x2a, 0x5c],
  [0x3a, 0x5f, 0xa8],
  [0x9a, 0x86, 0xa6],
  [0xe0, 0x8a, 0x3c],
  [0xf6, 0xe3, 0xa1],
];
export function rampColor(t: number): [number, number, number] {
  const x = Math.min(1, Math.max(0, t)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(x));
  const f = x - i;
  return [0, 1, 2].map((c) => (RAMP[i][c] + f * (RAMP[i + 1][c] - RAMP[i][c])) / 255) as [number, number, number];
}
const RAMP_CSS = `linear-gradient(to right, ${RAMP.map((c) => `rgb(${c.join(",")})`).join(", ")})`;

const GRAVITY: Record<Exclude<Gravity, "">, V3> = { "-z": [0, 0, -1], "+z": [0, 0, 1], "-x": [-1, 0, 0], "+x": [1, 0, 0], "-y": [0, -1, 0], "+y": [0, 1, 0] };
/** Standard gravity, mm/s². */
const G0 = 9806.65;
const ARCSEC = (180 / Math.PI) * 3600;
const THERMAL: Role[] = ["temp", "heat", "cool"];

/** A round number near v: 1, 2 or 5 times a power of ten. */
function nice(v: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

/** Numbers with a true minus sign, to three significant figures of `scale` (by default the largest) and at most three decimals. */
function fmtSet(xs: number[], scale = Math.max(...xs.map(Math.abs))): string[] {
  const d = scale > 0 ? Math.min(3, Math.max(0, 2 - Math.floor(Math.log10(scale)))) : 0;
  return xs.map((x) => fmtNum(x, d).replace("-", "−"));
}

/** A length in micrometers below a millimeter, else in millimeters. */
function fmtSmall(mm: number): string {
  return Math.abs(mm) < 1 ? `${fmtSet([mm * 1000])[0]} µm` : `${fmtSet([mm])[0]} mm`;
}

/** A number typed in a field, or NaN. */
const num = (s: string) => (s.trim() === "" ? NaN : Number(s));

export class AnalyzeTool {
  active = false;
  private d: AnalyzeDeps;
  private panel: HTMLElement | null = null;
  private role: Role = "hold";
  private faces: Record<Role, Set<number>> = { hold: new Set(), load: new Set(), probe: new Set(), temp: new Set(), heat: new Set(), cool: new Set() };
  private force: V3 = [0, 0, -100];
  private gravity: Gravity = "";
  private tempT = "20";
  private power = "1";
  private filmH = "5";
  private air = "20";
  private coolRest = false;
  private size: number | null = null;
  private E = "";
  private nu = "";
  private density = "";
  private k = "";
  private cte = "";
  private ref = "20";
  private materialName = "";
  private running = false;
  private error = "";
  private seq = 0;
  private result: (StudyResult & { wall: number }) | null = null;
  private show: Show = "displacement";
  private deformed = true;

  constructor(d: AnalyzeDeps) {
    this.d = d;
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.fillMaterial();
    this.paintFaces();
    this.render();
    this.d.onChange();
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.seq++;
    this.running = false;
    this.result = null;
    this.d.viewer.setStudyMesh(null);
    this.d.viewer.setFaceMarks([]);
    this.d.viewer.setHover(null);
    this.d.viewer.dom.style.cursor = "";
    this.render();
    this.d.onChange();
  }

  /** The material fields from the part's material, unless the user typed values for the same material. */
  private fillMaterial(): void {
    const mat = this.d.material();
    const name = mat?.name ?? "";
    if (name === this.materialName && (this.E || this.density)) return;
    this.materialName = name;
    const cat = MATERIAL_LIBRARY.find((c) => c.materials.some((m) => m.name === name));
    const entry = cat?.materials.find((m) => m.name === name);
    this.E = entry?.modulus ? String(entry.modulus) : "";
    this.nu = String(cat ? (POISSON[cat.category] ?? 0.3) : 0.3);
    this.density = mat ? String(mat.density) : "";
    this.k = entry?.conductivity ? String(entry.conductivity) : "";
    this.cte = entry?.cte !== undefined ? String(entry.cte) : "";
  }

  /** The solid was rebuilt: face ids may have changed, so the faces of the study and the results are dropped. */
  onRebuild(): void {
    if (!this.active) return;
    for (const s of Object.values(this.faces)) s.clear();
    this.result = null;
    this.seq++;
    this.running = false;
    this.d.viewer.setStudyMesh(null);
    this.fillMaterial();
    this.paintFaces();
    this.render();
  }

  hover(cx: number, cy: number): void {
    if (this.result) return;
    const p = this.d.viewer.pick(cx, cy, { faces: true });
    const face = p && p.kind === "face" ? p.id : null;
    this.d.viewer.setHover(face === null ? null : { kind: "face", id: face });
    this.d.viewer.dom.style.cursor = face === null ? "" : "pointer";
  }

  async clickAt(cx: number, cy: number): Promise<void> {
    if (this.result || this.running) return;
    const p = this.d.viewer.pick(cx, cy, { faces: true });
    if (!p || p.kind !== "face") return;
    this.toggleFace(p.id);
  }

  /**
   * Add the face to the set of the role, or take the face out. A face is held or loaded, not both, and takes at most
   * one of the roles of the heat study; probing goes with any role.
   */
  toggleFace(id: number, role: Role = this.role): void {
    const set = this.faces[role];
    if (set.has(id)) set.delete(id);
    else {
      set.add(id);
      if (role === "hold") this.faces.load.delete(id);
      if (role === "load") this.faces.hold.delete(id);
      if (THERMAL.includes(role)) for (const r of THERMAL) if (r !== role) this.faces[r].delete(id);
    }
    this.error = "";
    this.paintFaces();
    this.render();
  }

  private paintFaces(): void {
    const marks: { id: number; color: string }[] = [];
    // Painted in this order, so a face in two roles shows the later one.
    for (const r of ["probe", "cool", "heat", "temp", "load", "hold"] as Role[]) for (const id of this.faces[r]) marks.push({ id, color: ROLE_COLOR[r] });
    this.d.viewer.setFaceMarks(this.active && !this.result ? marks : []);
  }

  /** The largest element: twice the mean thickness of the solid (2V/A), held between 1/100 and 1/15 of the diagonal of the box, rounded. */
  autoSize(): number {
    const s = this.d.solid();
    if (!s || !s.bbox || !(s.volume > 0) || !(s.area > 0)) return 10;
    const diag = Math.hypot(...[0, 1, 2].map((k) => s.bbox!.max[k] - s.bbox!.min[k]));
    const thick = (2 * s.volume) / s.area;
    return nice(Math.min(diag / 15, Math.max(diag / 100, 2 * thick)));
  }

  private get mech(): boolean {
    return this.faces.hold.size > 0;
  }
  private get thermal(): boolean {
    return this.faces.temp.size > 0 || this.faces.heat.size > 0 || this.faces.cool.size > 0 || this.coolRest;
  }

  /** Why the study cannot run yet, or "". */
  private missing(): string {
    const { mech, thermal } = this;
    const f = this.faces;
    if (!mech && !thermal) return "Hold faces to find the stress, or give faces a temperature, heat or cooling to find the temperature.";
    if (mech && !f.load.size && !this.gravity && !thermal) return "Load a face, turn gravity on, or add a heat study.";
    if (thermal && !f.temp.size && !f.cool.size && !this.coolRest) return "The heat needs a way out: hold a face at a temperature or cool faces.";
    if (mech) {
      if (!(num(this.E) > 0)) return "Enter Young's modulus, or give the part a material that has one.";
      const nu = num(this.nu);
      if (!(nu >= 0 && nu < 0.5)) return "Poisson's ratio lies between 0 and 0.5.";
      if (this.gravity && !(num(this.density) > 0)) return "Gravity needs the density of the material.";
    }
    if (thermal) {
      if (!(num(this.k) > 0)) return "Enter the thermal conductivity of the material.";
      if (f.temp.size && !Number.isFinite(num(this.tempT))) return "Enter the temperature of the held faces.";
      if (f.heat.size && !Number.isFinite(num(this.power))) return "Enter the heat into the heated faces.";
      if ((f.cool.size || this.coolRest) && !(num(this.filmH) > 0 && Number.isFinite(num(this.air)))) return "Enter the film coefficient and the temperature of the air.";
      if (mech && !(num(this.cte) >= 0)) return "Enter the thermal expansion of the material.";
      if (mech && !Number.isFinite(num(this.ref))) return "Enter the temperature at which the part has the shape of the model.";
    }
    return "";
  }

  async solve(): Promise<void> {
    if (this.running || this.missing()) return;
    this.running = true;
    this.error = "";
    const my = ++this.seq;
    this.render();
    try {
      const f = this.faces;
      const ids = [...new Set(Object.values(f).flatMap((s) => [...s]))];
      const { brep, places } = await this.d.kernel.feInput(ids);
      const place = new Map(ids.map((id, i) => [id, places[i]]));
      const at = (s: Set<number>) => [...s].map((id) => place.get(id)!);
      const mech = this.mech;
      const thermal = this.thermal;
      const g = mech && this.gravity ? (GRAVITY[this.gravity].map((x) => x * G0) as V3) : null;
      const study: FEStudy = {
        brep,
        size: this.size ?? this.autoSize(),
        E: mech ? num(this.E) * 1000 : 0,
        nu: mech ? num(this.nu) : 0,
        density: num(this.density) || 0,
        gravity: g,
        fixed: mech ? at(f.hold) : [],
        loads: mech && f.load.size && this.force.some((x) => x !== 0) ? [{ faces: at(f.load), force: this.force.slice() as V3 }] : [],
        probes: [...f.probe].map((id) => [place.get(id)!]),
        heat: thermal
          ? {
              conductivity: num(this.k),
              expansion: num(this.cte) || 0,
              ref: num(this.ref) || 0,
              temps: f.temp.size ? [{ faces: at(f.temp), T: num(this.tempT) }] : [],
              heats: f.heat.size ? [{ faces: at(f.heat), power: num(this.power) }] : [],
              cools: f.cool.size ? [{ faces: at(f.cool), h: num(this.filmH), T: num(this.air) }] : [],
              coolRest: this.coolRest ? { h: num(this.filmH), T: num(this.air) } : null,
            }
          : null,
      };
      const t0 = performance.now();
      const r = await this.d.kernel.feSolve(study);
      if (my !== this.seq) return;
      this.result = { ...r, wall: performance.now() - t0 };
      this.show = r.mech ? "displacement" : "temperature";
      this.deformed = true;
      this.paintFaces();
      this.drawResult();
    } catch (err: any) {
      if (my !== this.seq) return;
      const msg = String(err?.message ?? err);
      this.error = msg.charAt(0).toUpperCase() + msg.slice(1);
    } finally {
      if (my === this.seq) {
        this.running = false;
        this.render();
      }
    }
  }

  /** Back from the results to the faces and loads of the study. */
  edit(): void {
    this.result = null;
    this.d.viewer.setStudyMesh(null);
    this.paintFaces();
    this.render();
  }

  /** The scale at which the largest displacement shows as 5% of the size of the part. */
  private exaggeration(): number {
    const m = this.result?.mech;
    const s = this.d.solid();
    if (!m || !s?.bbox || !(m.maxDisplacement.value > 0)) return 1;
    const diag = Math.hypot(...[0, 1, 2].map((k) => s.bbox!.max[k] - s.bbox!.min[k]));
    return nice((0.05 * diag) / m.maxDisplacement.value);
  }

  /** The range of the field shown: [low, high]. */
  private range(): [number, number] {
    const r = this.result!;
    if (this.show === "temperature" && r.heat) return [r.heat.min.value, r.heat.max.value];
    if (this.show === "stress" && r.mech) return [0, r.mech.maxStress.value];
    return [0, r.mech?.maxDisplacement.value ?? 0];
  }

  /** The boundary of the mesh in color, deformed at the exaggeration; each face gets vertices of its own, so the edges between faces stay sharp. */
  private drawResult(): void {
    const r = this.result;
    if (!r) return;
    const { positions, indices, displacement: u, stress, temperature, triSurface } = r.surface;
    const k = this.deformed && u ? this.exaggeration() : 0;
    const [lo, hi] = this.range();
    const span = hi - lo;
    const value = (v: number) => (this.show === "temperature" ? temperature![v] : this.show === "stress" ? stress![v] : Math.hypot(u![v * 3], u![v * 3 + 1], u![v * 3 + 2]));
    const key = new Map<number, number>();
    const pos: number[] = [];
    const col: number[] = [];
    const idx = new Uint32Array(indices.length);
    const nn = positions.length / 3;
    for (let t = 0; t < indices.length; t++) {
      const v = indices[t];
      const kk = triSurface[(t / 3) | 0] * nn + v;
      let at = key.get(kk);
      if (at === undefined) {
        at = pos.length / 3;
        key.set(kk, at);
        for (let c = 0; c < 3; c++) pos.push(positions[v * 3 + c] + (k ? k * u![v * 3 + c] : 0));
        col.push(...rampColor(span > 0 ? (value(v) - lo) / span : 0));
      }
      idx[t] = at;
    }
    this.d.viewer.setStudyMesh({ positions: Float32Array.from(pos), indices: idx, colors: Float32Array.from(col) });
  }

  /** What the tests read. */
  state(): { faces: Record<Role, number[]>; running: boolean; error: string; result: (StudyResult & { wall: number }) | null; missing: string } {
    const faces = Object.fromEntries(Object.entries(this.faces).map(([r, s]) => [r, [...s]])) as Record<Role, number[]>;
    return { faces, running: this.running, error: this.error, result: this.result, missing: this.missing() };
  }

  /** Settings for the tests and for Claude: the loads, the heat, the element size and the material values. */
  set(o: {
    gravity?: Gravity;
    force?: V3;
    size?: number | null;
    E?: number;
    nu?: number;
    density?: number;
    conductivity?: number;
    expansion?: number;
    ref?: number;
    temperature?: number;
    power?: number;
    film?: number;
    air?: number;
    coolRest?: boolean;
    role?: Role;
    show?: Show;
  }): void {
    if (o.gravity !== undefined) this.gravity = o.gravity;
    if (o.force) this.force = o.force.slice() as V3;
    if (o.size !== undefined) this.size = o.size;
    const text: [keyof typeof o, "E" | "nu" | "density" | "k" | "cte" | "ref" | "tempT" | "power" | "filmH" | "air"][] = [
      ["E", "E"],
      ["nu", "nu"],
      ["density", "density"],
      ["conductivity", "k"],
      ["expansion", "cte"],
      ["ref", "ref"],
      ["temperature", "tempT"],
      ["power", "power"],
      ["film", "filmH"],
      ["air", "air"],
    ];
    for (const [from, to] of text) if (o[from] !== undefined) this[to] = String(o[from]);
    if (o.coolRest !== undefined) this.coolRest = o.coolRest;
    if (o.role) this.role = o.role;
    if (o.show && this.result) {
      this.show = o.show;
      this.drawResult();
    }
    this.render();
  }

  // ---------- panel ----------

  render(): void {
    if (!this.active) {
      this.panel?.remove();
      this.panel = null;
      return;
    }
    if (!this.panel) {
      this.panel = h("div", { id: "fepanel" });
      this.d.host.append(this.panel);
    }
    const head = h("div", { class: "mhead" }, h("span", { class: "mtitle" }, this.result ? "Analysis results" : "Analysis"), h("button", { title: "Leave the analysis (Esc)", onclick: () => this.stop() }, "✕"));
    this.panel.replaceChildren(head, ...(this.result ? this.resultRows() : this.setupRows()));
  }

  private field(value: string, onchange: (v: string) => void, title: string, width = 56): HTMLInputElement {
    const el = h("input", { class: "fefield", value, title, style: `width: ${width}px` });
    el.addEventListener("change", () => {
      onchange(el.value.trim());
      this.render();
    });
    return el;
  }

  private setupRows(): HTMLElement[] {
    const rows: HTMLElement[] = [];
    const f = this.faces;
    const roleBtn = (r: Role, label: string, title: string) =>
      h("button", { class: `ferole${this.role === r ? " on" : ""}`, title, onclick: () => { this.role = r; this.render(); } }, h("span", { class: "feswatch", style: `background: ${ROLE_COLOR[r]}` }), label);
    rows.push(
      h("div", { class: "mnote" }, "Click faces to"),
      h(
        "div",
        { class: "feroles" },
        roleBtn("hold", "Hold", "Clicked faces are held fixed"),
        roleBtn("load", "Load", "Clicked faces carry the force below, spread evenly over their area"),
        roleBtn("probe", "Probe", "The results give the motion, the tilt and the temperature of each clicked face"),
      ),
      h(
        "div",
        { class: "feroles" },
        roleBtn("temp", "Fix °C", "Clicked faces are held at the temperature below"),
        roleBtn("heat", "Heat", "Clicked faces take in the heat below, spread evenly over their area"),
        roleBtn("cool", "Cool", "Clicked faces lose heat to the air below"),
      ),
    );
    const count = (n: number, set: Set<number>) =>
      h("span", { class: "fecount" }, n === 1 ? "1 face" : `${n} faces`, n ? h("button", { class: "felink", title: "Clear the faces", onclick: () => { set.clear(); this.paintFaces(); this.render(); } }, "clear") : null);
    const line = (label: string, ...rest: (HTMLElement | null)[]) => h("div", { class: "mrow" }, h("span", { class: "mlab" }, label), ...rest);
    const swatch = (r: Role) => h("span", { class: "feswatch", style: `background: ${ROLE_COLOR[r]}` });
    const roleLine = (r: Role, label: string) => h("div", { class: "mrow" }, h("span", { class: "mlab felab" }, swatch(r), label), count(f[r].size, f[r]));

    rows.push(roleLine("hold", "held"), roleLine("load", "loaded"));
    if (f.load.size) rows.push(line("force, N", h("span", { class: "fexyz" }, ...[0, 1, 2].map((c) => this.field(String(this.force[c]), (v) => { this.force[c] = Number(v) || 0; }, `${"xyz"[c]} component of the force, N`, 44)))));
    const grav = h("select", { class: "fefield", title: "The direction in which gravity pulls, in the axes of the part (with held faces)" }, ...(["", "-z", "+z", "-x", "+x", "-y", "+y"] as Gravity[]).map((g) => h("option", { value: g, selected: g === this.gravity }, g ? `toward ${g.replace("-", "−")}` : "off")));
    grav.addEventListener("change", () => {
      this.gravity = grav.value as Gravity;
      this.render();
    });
    rows.push(line("gravity", grav));
    rows.push(roleLine("probe", "probed"));
    rows.push(h("div", { class: "fesep" }));
    rows.push(roleLine("temp", "at a temperature"));
    if (f.temp.size) rows.push(line("temperature, °C", this.field(this.tempT, (v) => (this.tempT = v), "The temperature of the held faces, °C")));
    rows.push(roleLine("heat", "heated"));
    if (f.heat.size) rows.push(line("heat, W", this.field(this.power, (v) => (this.power = v), "The heat into the heated faces, W, spread evenly over their area")));
    rows.push(roleLine("cool", "cooled"));
    const rest = h("input", { type: "checkbox", checked: this.coolRest, title: "Cool also the faces with no role in the heat study" });
    rest.addEventListener("change", () => {
      this.coolRest = rest.checked;
      this.render();
    });
    rows.push(h("label", { class: "mrow fecheck" }, h("span", { class: "mlab" }, "cool all other faces too"), rest));
    if (f.cool.size || this.coolRest) {
      rows.push(line("film, W/(m²·K)", this.field(this.filmH, (v) => (this.filmH = v), "The film coefficient: ≈ 5 for still air, 10 to 50 for moving air")));
      rows.push(line("air, °C", this.field(this.air, (v) => (this.air = v), "The temperature of the air, °C")));
    }

    rows.push(h("div", { class: "fesep" }));
    if (this.materialName) rows.push(h("div", { class: "mnote" }, this.materialName));
    const { mech, thermal } = this;
    if (mech) {
      rows.push(line("Young's modulus, GPa", this.field(this.E, (v) => (this.E = v), "Young's modulus, GPa")));
      rows.push(line("Poisson's ratio", this.field(this.nu, (v) => (this.nu = v), "Poisson's ratio")));
      if (this.gravity) rows.push(line("density, g/cm³", this.field(this.density, (v) => (this.density = v), "Density, g/cm³: the mass for gravity")));
    }
    if (thermal) {
      rows.push(line("conductivity, W/(m·K)", this.field(this.k, (v) => (this.k = v), "Thermal conductivity, W/(m·K)")));
      if (mech) {
        rows.push(line("expansion, 10⁻⁶/K", this.field(this.cte, (v) => (this.cte = v), "Linear thermal expansion, 10⁻⁶ per kelvin")));
        rows.push(line("shape as drawn at, °C", this.field(this.ref, (v) => (this.ref = v), "The temperature at which the part has the shape of the model; the part grows by the expansion times the rise above this temperature")));
      }
    }
    const auto = this.autoSize();
    const sizeField = this.field(this.size === null ? "" : String(this.size), (v) => (this.size = Number(v) > 0 ? Number(v) : null), `The largest element of the mesh, mm. Empty: ${fmtNum(auto, 3)} mm, from the thickness of the part`);
    if (this.size === null) sizeField.placeholder = fmtNum(auto, 3);
    rows.push(line("largest element, mm", sizeField));
    const why = this.missing();
    if (this.error && !this.running) rows.push(h("div", { class: "mnote feerror" }, this.error));
    else if (why) rows.push(h("div", { class: "mnote" }, why));
    rows.push(h("div", { class: "fefoot" }, h("button", { class: "btn primary", disabled: !!why || this.running, onclick: () => void this.solve() }, this.running ? h("span", { class: "dots" }, "Meshing and solving") : "Solve")));
    return rows;
  }

  private resultRows(): HTMLElement[] {
    const r = this.result!;
    const { mech, heat } = r;
    const rows: HTMLElement[] = [];
    const opts: [Show, string][] = [];
    if (mech) opts.push(["displacement", "displacement"], ["stress", "stress (von Mises)"]);
    if (heat) opts.push(["temperature", "temperature"]);
    const showSel = h("select", { class: "fefield" }, ...opts.map(([v, label]) => h("option", { value: v, selected: this.show === v }, label)));
    showSel.addEventListener("change", () => {
      this.show = showSel.value as Show;
      this.drawResult();
      this.render();
    });
    rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "color"), showSel));
    if (mech) {
      const k = this.exaggeration();
      const shapeSel = h("select", { class: "fefield" }, h("option", { value: "1", selected: this.deformed }, `deformed ×${k.toLocaleString("en-US")}`), h("option", { value: "0", selected: !this.deformed }, "as made"));
      shapeSel.addEventListener("change", () => {
        this.deformed = shapeSel.value === "1";
        this.drawResult();
      });
      rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "shape"), shapeSel));
    }
    const [lo, hi] = this.range();
    const ends =
      this.show === "temperature" ? fmtSet([lo, hi], Math.max(hi - lo, 1e-9)).map((s) => `${s} °C`) : this.show === "stress" ? ["0", `${fmtSet([hi])[0]} MPa`] : ["0", fmtSmall(hi)];
    rows.push(h("div", { class: "felegend" }, h("div", { class: "febar", style: `background: ${RAMP_CSS}` }), h("div", { class: "feends" }, h("span", {}, ends[0]), h("span", {}, ends[1]))));
    const row = (label: string, text: string, title?: string) => h("div", { class: "mrow", title }, h("span", { class: "mlab" }, label), h("span", { class: "mval" }, text));
    if (mech) {
      rows.push(row("largest displacement", fmtSmall(mech.maxDisplacement.value)));
      rows.push(row("largest stress", `${fmtSet([mech.maxStress.value])[0]} MPa`, "Von Mises stress, averaged at the nodes. At a sharp inside corner the stress grows as the mesh gets finer."));
    }
    if (heat) {
      const t = fmtSet([heat.min.value, heat.max.value], Math.max(heat.max.value - heat.min.value, 1e-9));
      rows.push(row("temperature", `${t[0]} to ${t[1]} °C`));
    }
    const nprobe = mech?.probes.length ?? heat?.probes.length ?? 0;
    for (let i = 0; i < nprobe; i++) {
      const name = nprobe > 1 ? `probe ${i + 1}` : "probe";
      const p = mech?.probes[i];
      if (p) {
        const n = p.normal;
        const th = p.rotation;
        const along = th[0] * n[0] + th[1] * n[1] + th[2] * n[2];
        const tilt = Math.hypot(th[0] - along * n[0], th[1] - along * n[1], th[2] - along * n[2]);
        rows.push(row(`${name} motion`, `(${fmtSet(p.displacement.map((x) => x * 1000)).join(", ")}) µm`, "The motion of the center of the face, x, y and z"));
        rows.push(row(`${name} tilt`, `${fmtSet([tilt * ARCSEC])[0]}″`, "The turn of the face about axes in the plane of the face, from the rigid motion that best fits the face; for a curved face, the turn about axes across the mean normal"));
        rows.push(row(`${name} turn`, `(${fmtSet(th.map((x) => x * ARCSEC)).join(", ")})″`, "The turn about x, y and z"));
      }
      if (heat) rows.push(row(`${name} temperature`, `${fmtSet([heat.probes[i]], Math.max(heat.max.value - heat.min.value, 1e-9))[0]} °C`, "The mean temperature over the face"));
    }
    if (mech) {
      rows.push(row("load", `${fmtNum(Math.hypot(...mech.load), 4)} N`, "The sum of the forces on the part, gravity included"));
      rows.push(row("held by the supports", `${fmtNum(Math.hypot(...mech.reaction), 4)} N`, "The sum of the forces at the held faces, which balances the load"));
    }
    if (heat) {
      const watts = (x: number) => `${fmtSet([x], Math.max(Math.abs(x), heat.heatIn, 1e-9))[0]} W`;
      if (heat.heatIn) rows.push(row("heat in", watts(heat.heatIn)));
      if (heat.heatOutFixed.length) rows.push(row("out at fixed temperature", watts(heat.heatOutFixed.reduce((a, b) => a + b, 0)), "The heat that leaves through the faces held at a temperature; negative where heat enters there"));
      if (heat.heatOutCooled.length) rows.push(row("out to the air", watts(heat.heatOutCooled.reduce((a, b) => a + b, 0))));
    }
    const unknowns = (mech?.unknowns ?? 0) + (heat?.unknowns ?? 0);
    const steps = [mech ? `${mech.iterations} steps for the displacement` : "", heat ? `${heat.iterations} for the temperature` : ""].filter(Boolean).join(", ");
    rows.push(row("mesh", `${r.elements.toLocaleString("en-US")} elements`, `Second-order tetrahedra of at most ${fmtNum(r.size, 3)} mm; ${unknowns.toLocaleString("en-US")} unknowns`));
    rows.push(row("time", `${fmtNum(r.wall / 1000, 1)} s`, `Meshing and solving; ${steps} of the conjugate gradient method`));
    rows.push(h("div", { class: "fefoot" }, h("button", { class: "btn", onclick: () => this.edit() }, "Change the study")));
    return rows;
  }
}
