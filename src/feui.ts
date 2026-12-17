// The Analyze tool: a study of the part by finite elements (fe.ts). A click on a face holds the face fixed, loads the face
// or probes the face; gravity can act along an axis. The study runs on a kernel process of its own (fekernel.ts; gmsh
// meshes the part in the desktop app). The panel then shows the displacement or the stress in color on the deformed
// part, with the motion and the tilt of each probed face. This file holds the interface and has no dependency on the
// geometry library.
import type { FEResult } from "./fe.ts";
import type { FEStudy } from "./fekernel.ts";
import type { V3 } from "./model.ts";
import { MATERIAL_LIBRARY } from "./materials.ts";
import { fmtNum, h } from "./util.ts";
import type { Viewer } from "./viewer.ts";

type Role = "hold" | "load" | "probe";
type Gravity = "" | "-z" | "+z" | "-x" | "+x" | "-y" | "+y";

export interface AnalyzeDeps {
  viewer: Viewer;
  host: HTMLElement;
  kernel: {
    feInput(faceIds: number[]): Promise<{ brep: string; places: number[] }>;
    feSolve(study: FEStudy): Promise<FEResult & { size: number }>;
  };
  /** The part's material, if it has one. */
  material: () => { name: string; density: number } | null;
  /** The solid as built last: volume (mm³), area (mm²) and box. */
  solid: () => { volume: number; area: number; bbox: { min: V3; max: V3 } | null } | null;
  onChange: () => void;
}

/** The colors of the faces in the study: held navy, loaded vermilion, probed yellow (told apart by lightness too). */
export const ROLE_COLOR: Record<Role, string> = { hold: "#004c8c", load: "#d55e00", probe: "#e0c000" };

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

/** A round number near v: 1, 2 or 5 times a power of ten. */
function nice(v: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

/** Numbers with a true minus sign, to three significant figures of the largest and at most three decimals. */
function fmtSet(xs: number[]): string[] {
  const top = Math.max(...xs.map(Math.abs));
  const d = top > 0 ? Math.min(3, Math.max(0, 2 - Math.floor(Math.log10(top)))) : 0;
  return xs.map((x) => fmtNum(x, d).replace("-", "−"));
}

/** A length in micrometers below a millimeter, else in millimeters, with a true minus sign. */
function fmtSmall(mm: number): string {
  return Math.abs(mm) < 1 ? `${fmtSet([mm * 1000])[0]} µm` : `${fmtSet([mm])[0]} mm`;
}

export class AnalyzeTool {
  active = false;
  private d: AnalyzeDeps;
  private panel: HTMLElement | null = null;
  private role: Role = "hold";
  private hold = new Set<number>();
  private load = new Set<number>();
  private probe = new Set<number>();
  private force: V3 = [0, 0, -100];
  private gravity: Gravity = "";
  private size: number | null = null;
  private E = "";
  private nu = "";
  private density = "";
  private materialName = "";
  private running = false;
  private error = "";
  private seq = 0;
  private result: (FEResult & { size: number; wall: number }) | null = null;
  private probed: number[] = [];
  private show: "displacement" | "stress" = "displacement";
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
  }

  /** The solid was rebuilt: face ids may have changed, so the faces of the study and the results are dropped. */
  onRebuild(): void {
    if (!this.active) return;
    this.hold.clear();
    this.load.clear();
    this.probe.clear();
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

  /** Add the face to the set of the current role, or take it out. A face is held or loaded, not both. */
  toggleFace(id: number, role: Role = this.role): void {
    const set = this[role];
    if (set.has(id)) set.delete(id);
    else {
      set.add(id);
      if (role === "hold") this.load.delete(id);
      if (role === "load") this.hold.delete(id);
    }
    this.error = "";
    this.paintFaces();
    this.render();
  }

  private paintFaces(): void {
    const marks: { id: number; color: string }[] = [];
    for (const id of this.probe) marks.push({ id, color: ROLE_COLOR.probe });
    for (const id of this.load) marks.push({ id, color: ROLE_COLOR.load });
    for (const id of this.hold) marks.push({ id, color: ROLE_COLOR.hold });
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

  /** Why the study cannot run yet, or "". */
  private missing(): string {
    if (!this.hold.size) return "Hold at least one face.";
    if (!this.load.size && !this.gravity) return "Load a face or turn gravity on.";
    const E = Number(this.E), nu = Number(this.nu), rho = Number(this.density);
    if (!(E > 0)) return "Enter Young's modulus, or give the part a material that has one.";
    if (!(nu >= 0 && nu < 0.5)) return "Poisson's ratio lies between 0 and 0.5.";
    if (this.gravity && !(rho > 0)) return "Gravity needs the density of the material.";
    return "";
  }

  async solve(): Promise<void> {
    if (this.running || this.missing()) return;
    this.running = true;
    this.error = "";
    const my = ++this.seq;
    this.render();
    try {
      const ids = [...new Set([...this.hold, ...this.load, ...this.probe])];
      const { brep, places } = await this.d.kernel.feInput(ids);
      const place = new Map(ids.map((id, i) => [id, places[i]]));
      const at = (s: Set<number>) => [...s].map((id) => place.get(id)!);
      const probed = [...this.probe];
      const g = this.gravity ? GRAVITY[this.gravity].map((x) => x * G0) as V3 : null;
      const study: FEStudy = {
        brep,
        size: this.size ?? this.autoSize(),
        E: Number(this.E) * 1000,
        nu: Number(this.nu),
        density: Number(this.density) || 0,
        gravity: g,
        fixed: at(this.hold),
        loads: this.load.size && this.force.some((f) => f !== 0) ? [{ faces: at(this.load), force: this.force.slice() as V3 }] : [],
        probes: probed.map((id) => [place.get(id)!]),
      };
      const t0 = performance.now();
      const r = await this.d.kernel.feSolve(study);
      if (my !== this.seq) return;
      this.result = { ...r, wall: performance.now() - t0 };
      this.probed = probed;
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
    const r = this.result;
    const s = this.d.solid();
    if (!r || !s?.bbox || !(r.maxDisplacement.value > 0)) return 1;
    const diag = Math.hypot(...[0, 1, 2].map((k) => s.bbox!.max[k] - s.bbox!.min[k]));
    return nice((0.05 * diag) / r.maxDisplacement.value);
  }

  /** The boundary of the mesh in color, deformed at the exaggeration; each face gets vertices of its own, so the edges between faces stay sharp. */
  private drawResult(): void {
    const r = this.result;
    if (!r) return;
    const { positions, indices, displacement, stress, triSurface } = r.surface;
    const k = this.deformed ? this.exaggeration() : 0;
    const values = this.show === "stress" ? stress : null;
    const top = this.show === "stress" ? r.maxStress.value : r.maxDisplacement.value;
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
        for (let c = 0; c < 3; c++) pos.push(positions[v * 3 + c] + k * displacement[v * 3 + c]);
        const value = values ? values[v] : Math.hypot(displacement[v * 3], displacement[v * 3 + 1], displacement[v * 3 + 2]);
        col.push(...rampColor(top > 0 ? value / top : 0));
      }
      idx[t] = at;
    }
    this.d.viewer.setStudyMesh({ positions: Float32Array.from(pos), indices: idx, colors: Float32Array.from(col) });
  }

  /** What the tests read. */
  state(): { hold: number[]; load: number[]; probe: number[]; running: boolean; error: string; result: (FEResult & { size: number; wall: number }) | null; missing: string } {
    return { hold: [...this.hold], load: [...this.load], probe: [...this.probe], running: this.running, error: this.error, result: this.result, missing: this.missing() };
  }

  /** Settings for the tests and for Claude: gravity, the force on the loaded faces, the element size and the material values. */
  set(o: { gravity?: Gravity; force?: V3; size?: number | null; E?: number; nu?: number; density?: number; role?: Role }): void {
    if (o.gravity !== undefined) this.gravity = o.gravity;
    if (o.force) this.force = o.force.slice() as V3;
    if (o.size !== undefined) this.size = o.size;
    if (o.E !== undefined) this.E = String(o.E);
    if (o.nu !== undefined) this.nu = String(o.nu);
    if (o.density !== undefined) this.density = String(o.density);
    if (o.role) this.role = o.role;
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
    const roleBtn = (r: Role, label: string, title: string) =>
      h("button", { class: `ferole${this.role === r ? " on" : ""}`, title, onclick: () => { this.role = r; this.render(); } }, h("span", { class: "feswatch", style: `background: ${ROLE_COLOR[r]}` }), label);
    rows.push(
      h("div", { class: "mnote" }, "Click faces to"),
      h(
        "div",
        { class: "feroles" },
        roleBtn("hold", "Hold", "Clicked faces are held fixed"),
        roleBtn("load", "Load", "Clicked faces carry the force below, spread evenly over their area"),
        roleBtn("probe", "Probe", "The results give the motion and the tilt of each clicked face"),
      ),
    );
    const count = (n: number, set: Set<number>) =>
      h("span", { class: "fecount" }, n === 1 ? "1 face" : `${n} faces`, n ? h("button", { class: "felink", title: "Clear the faces", onclick: () => { set.clear(); this.paintFaces(); this.render(); } }, "clear") : null);
    rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "held"), count(this.hold.size, this.hold)));
    rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "loaded"), count(this.load.size, this.load)));
    if (this.load.size) {
      rows.push(
        h(
          "div",
          { class: "mrow" },
          h("span", { class: "mlab" }, "force, N"),
          h("span", { class: "fexyz" }, ...[0, 1, 2].map((c) => this.field(String(this.force[c]), (v) => { this.force[c] = Number(v) || 0; }, `${"xyz"[c]} component of the force, N`, 44))),
        ),
      );
    }
    rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "probed"), count(this.probe.size, this.probe)));
    const grav = h("select", { class: "fefield", title: "The direction in which gravity pulls, in the axes of the part" }, ...(["", "-z", "+z", "-x", "+x", "-y", "+y"] as Gravity[]).map((g) => h("option", { value: g, selected: g === this.gravity }, g ? `toward ${g.replace("-", "−")}` : "off")));
    grav.addEventListener("change", () => {
      this.gravity = grav.value as Gravity;
      this.render();
    });
    rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "gravity"), grav));
    rows.push(h("div", { class: "fesep" }));
    if (this.materialName) rows.push(h("div", { class: "mnote" }, this.materialName));
    rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "Young's modulus, GPa"), this.field(this.E, (v) => (this.E = v), "Young's modulus, GPa")));
    rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "Poisson's ratio"), this.field(this.nu, (v) => (this.nu = v), "Poisson's ratio")));
    rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "density, g/cm³"), this.field(this.density, (v) => (this.density = v), "Density, g/cm³: the mass for gravity")));
    const auto = this.autoSize();
    rows.push(
      h(
        "div",
        { class: "mrow" },
        h("span", { class: "mlab" }, "largest element, mm"),
        this.field(this.size === null ? "" : String(this.size), (v) => (this.size = Number(v) > 0 ? Number(v) : null), `The largest element of the mesh, mm. Empty: ${fmtNum(auto, 3)} mm, from the thickness of the part`),
      ),
    );
    if (this.size === null) rows[rows.length - 1].querySelector("input")!.placeholder = fmtNum(auto, 3);
    const why = this.missing();
    if (this.error && !this.running) rows.push(h("div", { class: "mnote feerror" }, this.error));
    else if (why) rows.push(h("div", { class: "mnote" }, why));
    rows.push(h("div", { class: "fefoot" }, h("button", { class: "btn primary", disabled: !!why || this.running, onclick: () => void this.solve() }, this.running ? h("span", { class: "dots" }, "Meshing and solving") : "Solve")));
    return rows;
  }

  private resultRows(): HTMLElement[] {
    const r = this.result!;
    const rows: HTMLElement[] = [];
    const showSel = h("select", { class: "fefield" }, h("option", { value: "displacement", selected: this.show === "displacement" }, "displacement"), h("option", { value: "stress", selected: this.show === "stress" }, "stress (von Mises)"));
    showSel.addEventListener("change", () => {
      this.show = showSel.value as "displacement" | "stress";
      this.drawResult();
      this.render();
    });
    const k = this.exaggeration();
    const shapeSel = h("select", { class: "fefield" }, h("option", { value: "1", selected: this.deformed }, `deformed ×${k.toLocaleString("en-US")}`), h("option", { value: "0", selected: !this.deformed }, "as made"));
    shapeSel.addEventListener("change", () => {
      this.deformed = shapeSel.value === "1";
      this.drawResult();
    });
    rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "color"), showSel));
    rows.push(h("div", { class: "mrow" }, h("span", { class: "mlab" }, "shape"), shapeSel));
    const top = this.show === "stress" ? `${fmtSet([r.maxStress.value])[0]} MPa` : fmtSmall(r.maxDisplacement.value);
    rows.push(h("div", { class: "felegend" }, h("div", { class: "febar", style: `background: ${RAMP_CSS}` }), h("div", { class: "feends" }, h("span", {}, "0"), h("span", {}, top))));
    const row = (label: string, text: string, title?: string) => h("div", { class: "mrow", title }, h("span", { class: "mlab" }, label), h("span", { class: "mval" }, text));
    rows.push(row("largest displacement", fmtSmall(r.maxDisplacement.value)));
    rows.push(row("largest stress", `${fmtSet([r.maxStress.value])[0]} MPa`, "Von Mises stress, averaged at the nodes. At a sharp inside corner the stress grows as the mesh gets finer."));
    r.probes.forEach((p, i) => {
      const n = p.normal;
      const th = p.rotation;
      const along = th[0] * n[0] + th[1] * n[1] + th[2] * n[2];
      const tilt = Math.hypot(th[0] - along * n[0], th[1] - along * n[1], th[2] - along * n[2]);
      const name = r.probes.length > 1 ? `probe ${i + 1}` : "probe";
      rows.push(row(`${name} motion`, `(${fmtSet(p.displacement.map((x) => x * 1000)).join(", ")}) µm`, "The motion of the center of the face, x, y and z"));
      rows.push(row(`${name} tilt`, `${fmtSet([tilt * ARCSEC])[0]}″`, "The turn of the face about axes in the plane of the face, from the rigid motion that best fits the face; for a curved face, the turn about axes across the mean normal"));
      rows.push(row(`${name} turn`, `(${fmtSet(th.map((x) => x * ARCSEC)).join(", ")})″`, "The turn about x, y and z"));
    });
    const load = Math.hypot(...r.load);
    const reaction = Math.hypot(...r.reaction);
    rows.push(row("load", `${fmtNum(load, 4)} N`, "The sum of the forces on the part, gravity included"));
    rows.push(row("held by the supports", `${fmtNum(reaction, 4)} N`, "The sum of the forces at the held faces, which balances the load"));
    rows.push(row("mesh", `${r.elements.toLocaleString("en-US")} elements`, `Second-order tetrahedra of at most ${fmtNum(r.size, 3)} mm; ${r.unknowns.toLocaleString("en-US")} unknowns`));
    rows.push(row("time", `${fmtNum(r.wall / 1000, 1)} s`, `Meshing and solving; the solution took ${fmtNum((r.times.assemble + r.times.setup + r.times.solve + r.times.results) / 1000, 1)} s and ${r.iterations} steps of the conjugate gradient method`));
    if (this.probed.length) this.d.viewer.setFaceMarks([]);
    rows.push(h("div", { class: "fefoot" }, h("button", { class: "btn", onclick: () => this.edit() }, "Change the study")));
    return rows;
  }
}
