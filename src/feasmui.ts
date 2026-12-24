// The Analyze tool in an assembly: a study of placed parts by finite elements (fekernel.ts feAsmSolve). Each part has
// a role: elastic (meshed; elastic parts that touch are bonded where they touch), rigid (a body that moves as a whole,
// such as a lens or a camera), a spring (a joint between the parts on its two sides, such as a rubber mount) or left
// out. A click on a part with a role chosen in the panel gives the part that role; a click on a face gives the face
// the role chosen, as for a part (feui.ts). Faces of rigid parts can be held, loaded and probed; the heat study runs in
// the elastic parts. This file holds the interface and has no dependency on the geometry library.
import type { AsmFace, AsmPartStudy, AsmStudy, AsmStudyResult, StudyProgress } from "./fekernel.ts";
import type { FaceMeta } from "./engine.ts";
import type { AsmStudyField, AsmStudySettings, Quat } from "./assembly.ts";
import { findMateFace } from "./mates.ts";
import type { V3 } from "./model.ts";
import { MATERIAL_LIBRARY } from "./materials.ts";
import { autoSizeOf, fmtSet, GRAVITY, MESH_FACTOR, num, POISSON, ROLE_COLOR, SOLVER_FIELDS, STUDY_START, StudyTool, THERMAL } from "./feui.ts";
import type { Gravity, MeshLevel, Role, ShownResult, SolverField, StudyDeps } from "./feui.ts";
import { fmtNum, h, ICONS } from "./util.ts";

export type PartRole = "solid" | "rigid" | "spring" | "out";

/**
 * The colors of the part roles over the parts: rigid dark green, spring sienna, left out pale gray. Under protan and
 * deutan simulation each differs from the face colors (ROLE_COLOR) and from the other by ΔE ≥ 17.
 */
export const PART_COLOR: Record<PartRole, string> = { solid: "", rigid: "#2f6b4f", spring: "#a0522d", out: "#d4d7dc" };
const PART_WORD: Record<PartRole, string> = { solid: "elastic", rigid: "rigid", spring: "spring", out: "left out" };

/** A part of the assembly as the study sees it. */
export interface StudyPart {
  id: string;
  name: string;
  kind: "made" | "purchased" | "hardware";
  material: { name: string; density: number } | null;
  volume: number;
  area: number;
  bbox: { min: V3; max: V3 } | null;
  placements: { id: string; name: string; pos: V3; quat: Quat }[];
}

export interface AsmAnalyzeDeps extends StudyDeps {
  kernel: {
    feAsmInput(parts: { key: string; name: string; faces: Pick<FaceMeta, "type" | "c" | "n" | "area" | "axis">[] }[]): Promise<{ key: string; brep: string; places: number[] }[]>;
    feAsmSolve(study: AsmStudy, onProgress?: (p: StudyProgress) => void): Promise<AsmStudyResult>;
  };
  asm: {
    parts(): StudyPart[];
    faceAt(cx: number, cy: number): { inst: string; face: FaceMeta } | null;
    instanceAt(cx: number, cy: number): string | null;
    setMarks(marks: { inst: string; face: FaceMeta | null; color: string }[]): void;
    prepare(partIds: string[]): Promise<void>;
    box(): { min: V3; max: V3 } | null;
    /** The faces of a placement as built, or none while the part is not built. */
    facesOf(inst: string): FaceMeta[];
    /** The groups of placements that touch, directly or through others, within the gap: a group for each, -1 for one not built. */
    touchGroups(insts: string[], gap: number): number[];
    /** The setup of the study the assembly keeps, and a new setup to keep. */
    saved(): AsmStudySettings | undefined;
    save(s: AsmStudySettings): void;
  };
}

/** The settings of a part in the study: its role and the values typed for it (text of the fields). */
type PartSettings = { role: PartRole } & Record<AsmStudyField, string>;
const FIELDS: AsmStudyField[] = ["E", "nu", "density", "k", "cte", "mass", "axial", "shear"];
const ROLES: Role[] = ["hold", "load", "probe", "temp", "heat", "cool"];
/** The distance at which parts touch, mm, as the field starts. */
const GAP = "0.05";

/** Soft materials by name: rubber, foam, felt and the like. */
const SOFT = /rubber|elastomer|epdm|silicone|sponge|felt|foam|neoprene|urethane|viton|nitrile|fkm/i;
/** Bought parts that carry no load: cables, glands, connectors. */
const LIMP = /cable|harness|lead|wire|placeholder|gland|connector|plug/i;
/** Soft parts that fill a gap rather than carry a load, by name or material: thermal pads, gaskets, seals, tape. */
const FILLER = /thermal|gap pad|gap filler|gasket|seal|tape|o-?ring|wiper/i;

/**
 * The role a part starts with: hardware is left out (the bond where parts touch stands for the screws); a bought soft
 * part (a rubber mount) is a spring, but a soft part that fills a gap (a thermal pad, a gasket) and a made soft part
 * (a seal) are left out; cables and the like are left out; other bought parts are rigid; a part whose material has a
 * modulus is elastic; the rest is left out.
 */
export function defaultRole(p: Pick<StudyPart, "name" | "kind" | "material">): PartRole {
  if (p.kind === "hardware") return "out";
  const mat = p.material?.name ?? "";
  const entry = MATERIAL_LIBRARY.flatMap((c) => c.materials.map((m) => ({ ...m, category: c.category }))).find((m) => m.name === mat);
  const soft = SOFT.test(mat) || entry?.category === "Elastomers";
  if (soft) return p.kind === "purchased" && !FILLER.test(`${p.name} ${mat}`) ? "spring" : "out";
  if (p.kind === "purchased") return LIMP.test(p.name) ? "out" : "rigid";
  return entry?.modulus ? "solid" : "out";
}

const faceKey = (inst: string, face: FaceMeta) => `${inst}\u0001${face.id}`;

export class AsmAnalyzeTool extends StudyTool<string> {
  protected declare d: AsmAnalyzeDeps;
  protected words = { gravity: "The direction in which gravity pulls, in the axes of the assembly (with held faces)", load: "the parts", held: "each part has", material: "Parts" };
  /** The face of each key. */
  private faceOf = new Map<string, { inst: string; face: FaceMeta }>();
  private settings = new Map<string, PartSettings>();
  /** The part role a click gives, or null while clicks pick faces. */
  private partPick: PartRole | null = null;
  /** The part whose fields are open in the list. */
  private openPart: string | null = null;
  private gap = GAP;
  /** The distance within which rigid parts move as one, mm, as typed: empty for the gap. */
  private rigidGap = "";
  private hoverMark: { inst: string; face: FaceMeta | null; color: string } | null = null;
  private notice = "";
  /** The parts that the last solve found held by nothing, before it meshed them. */
  private loose: string[] = [];
  /** The spring whose stiffness the setup still needs, as the last look at the setup found it. */
  private springToFix: string | null = null;
  /** The setup as the assembly keeps it: what the panel cannot show (parts hidden or not built) is kept as read. */
  private kept: Required<Pick<AsmStudySettings, "parts" | "faces">> = { parts: [], faces: [] };
  /** The setup last kept, as text: a change to the setup is kept with the assembly. */
  private keptText = "";

  constructor(d: AsmAnalyzeDeps) {
    super(d);
  }

  /** The settings a part starts with: the default role and the values of the material. */
  private startOf(p: StudyPart): PartSettings {
    const cat = MATERIAL_LIBRARY.find((c) => c.materials.some((m) => m.name === p.material?.name));
    const entry = cat?.materials.find((m) => m.name === p.material?.name);
    return {
      role: defaultRole(p),
      E: entry?.modulus ? String(entry.modulus) : "",
      nu: String(entry?.poisson ?? (cat ? (POISSON[cat.category] ?? 0.3) : 0.3)),
      density: p.material ? String(p.material.density) : "",
      k: entry?.conductivity ? String(entry.conductivity) : "",
      cte: entry?.cte !== undefined ? String(entry.cte) : "",
      mass: "",
      axial: "",
      shear: "",
    };
  }

  /** The parts shown, each with its settings (the settings the part starts with, the first time the part is seen). */
  private parts(): (StudyPart & { s: PartSettings })[] {
    return this.d.asm.parts().map((p) => {
      let s = this.settings.get(p.id);
      if (!s) {
        s = this.startOf(p);
        this.settings.set(p.id, s);
      }
      return { ...p, s };
    });
  }

  /** The setup the assembly keeps, read when the panel opens. Faces that are gone leave the study, with a note. */
  protected prepare(): void {
    const saved = this.d.asm.saved() ?? {};
    this.settings.clear();
    this.faceOf.clear();
    for (const set of Object.values(this.faces)) set.clear();
    this.result = null;
    this.error = "";
    this.notice = "";
    this.partPick = null;
    this.openPart = null;
    this.force = Array.isArray(saved.force) && saved.force.length === 3 ? (saved.force.map(Number) as V3) : (STUDY_START.force.slice() as V3);
    this.gravity = saved.gravity && saved.gravity in GRAVITY ? (saved.gravity as Gravity) : "";
    this.tempT = saved.temperature ?? STUDY_START.tempT;
    this.power = saved.power ?? STUDY_START.power;
    this.filmH = saved.film ?? STUDY_START.filmH;
    this.air = saved.air ?? STUDY_START.air;
    this.coolRest = saved.coolRest === true;
    this.ref = saved.ref ?? STUDY_START.ref;
    this.size = typeof saved.size === "number" && saved.size > 0 ? saved.size : null;
    this.gap = saved.gap ?? GAP;
    this.rigidGap = saved.rigidGap ?? "";
    this.kind = saved.kind === "modes" ? "modes" : "loads";
    this.role = "hold";
    this.modeCount = typeof saved.modes === "string" ? saved.modes : STUDY_START.modes;
    this.meshLevel = saved.mesh && saved.mesh in MESH_FACTOR ? (saved.mesh as MeshLevel) : "standard";
    this.solverText = Object.fromEntries(SOLVER_FIELDS.map((k) => [k, typeof saved.solver?.[k] === "string" ? saved.solver[k]! : ""])) as Record<SolverField, string>;
    const parts = this.parts();
    const shown = new Set(parts.map((p) => p.id));
    for (const e of saved.parts ?? []) {
      const p = parts.find((q) => q.id === e.part);
      if (!p) continue;
      if (e.role && e.role in PART_COLOR) p.s.role = e.role;
      for (const k of FIELDS) if (typeof e[k] === "string") p.s[k] = e[k]!;
    }
    this.kept = { parts: (saved.parts ?? []).filter((e) => !shown.has(e.part)), faces: [] };
    let lost = 0;
    for (const f of saved.faces ?? []) {
      const part = this.partOfInst(f.inst);
      const faces = part ? this.d.asm.facesOf(f.inst) : [];
      if (!part || !faces.length) {
        this.kept.faces.push(f);
        continue;
      }
      const face = ROLES.includes(f.role) ? findMateFace(faces, f.face) : null;
      if (!face || !this.allowed(part.s.role, f.role)) {
        lost++;
        continue;
      }
      const key = faceKey(f.inst, face);
      this.faceOf.set(key, { inst: f.inst, face });
      this.faces[f.role].add(key);
    }
    if (lost) this.notice = `${lost === 1 ? "A face" : `${lost} faces`} of the study saved with the assembly ${lost === 1 ? "is" : "are"} no longer on the parts.`;
    this.keptText = JSON.stringify(this.setup());
  }

  /** The setup of the study as the assembly keeps it. */
  private setup(): AsmStudySettings {
    const parts: NonNullable<AsmStudySettings["parts"]> = [];
    for (const p of this.parts()) {
      const start = this.startOf(p);
      const e: NonNullable<AsmStudySettings["parts"]>[number] = { part: p.id };
      if (p.s.role !== start.role) e.role = p.s.role;
      for (const k of FIELDS) if (p.s[k] !== start[k]) e[k] = p.s[k];
      if (Object.keys(e).length > 1) parts.push(e);
    }
    const faces: NonNullable<AsmStudySettings["faces"]> = [];
    for (const role of ROLES)
      for (const key of this.faces[role]) {
        const f = this.faceOf.get(key);
        if (f) faces.push({ role, inst: f.inst, face: { name: f.face.name, type: f.face.type, c: f.face.c, n: f.face.n } });
      }
    const s: AsmStudySettings = { parts: [...parts, ...this.kept.parts], faces: [...faces, ...this.kept.faces], force: this.force.slice() as V3, gravity: this.gravity };
    if (this.tempT !== STUDY_START.tempT) s.temperature = this.tempT;
    if (this.power !== STUDY_START.power) s.power = this.power;
    if (this.filmH !== STUDY_START.filmH) s.film = this.filmH;
    if (this.air !== STUDY_START.air) s.air = this.air;
    if (this.coolRest) s.coolRest = true;
    if (this.ref !== STUDY_START.ref) s.ref = this.ref;
    if (this.size !== null) s.size = this.size;
    if (this.gap !== GAP) s.gap = this.gap;
    if (this.rigidGap.trim()) s.rigidGap = this.rigidGap;
    if (this.kind === "modes") s.kind = "modes";
    if (this.modeCount !== STUDY_START.modes) s.modes = this.modeCount;
    if (this.meshLevel !== "standard") s.mesh = this.meshLevel;
    const solver = Object.fromEntries(SOLVER_FIELDS.filter((k) => this.solverText[k].trim()).map((k) => [k, this.solverText[k].trim()]));
    if (Object.keys(solver).length) s.solver = solver;
    return s;
  }

  /** The panel drawn again; a change to the setup is kept with the assembly. */
  render(): void {
    super.render();
    if (!this.active) return;
    const s = this.setup();
    const text = JSON.stringify(s);
    if (text === this.keptText) return;
    this.keptText = text;
    this.d.asm.save(s);
  }

  private partOfInst(inst: string): (StudyPart & { s: PartSettings }) | undefined {
    return this.parts().find((p) => p.placements.some((q) => q.id === inst));
  }

  /** Whether a face of a part with this role can take the face role. */
  private allowed(part: PartRole, role: Role): boolean {
    if (part === "solid") return true;
    if (part === "rigid") return !THERMAL.includes(role);
    return false;
  }

  protected leave(): void {
    this.hoverMark = null;
    this.d.viewer.dom.style.cursor = "";
  }

  protected chooseRole(r: Role): void {
    this.partPick = null;
    super.chooseRole(r);
  }
  protected roleOn(r: Role): boolean {
    return this.partPick === null && super.roleOn(r);
  }

  /** The assembly changed: placements may be gone, so the faces of the study and the results are dropped. */
  onAssemblyChange(): void {
    if (!this.active) return;
    this.dropStudy();
    this.faceOf.clear();
    this.paintFaces();
    this.render();
  }

  hover(cx: number, cy: number): void {
    if (this.result) return;
    let mark: typeof this.hoverMark = null;
    if (this.partPick) {
      const inst = this.d.asm.instanceAt(cx, cy);
      if (inst) mark = { inst, face: null, color: PART_COLOR[this.partPick] || "#8fa3bf" };
    } else {
      const hit = this.d.asm.faceAt(cx, cy);
      const part = hit && this.partOfInst(hit.inst);
      if (hit && part && this.allowed(part.s.role, this.role)) mark = { inst: hit.inst, face: hit.face, color: ROLE_COLOR[this.role] };
    }
    const same = mark?.inst === this.hoverMark?.inst && mark?.face?.id === this.hoverMark?.face?.id && mark?.color === this.hoverMark?.color;
    this.hoverMark = mark;
    this.d.viewer.dom.style.cursor = mark ? "pointer" : "";
    if (!same) this.paintFaces();
  }

  async clickAt(cx: number, cy: number): Promise<void> {
    if (this.result || this.running) return;
    if (this.partPick) {
      const inst = this.d.asm.instanceAt(cx, cy);
      const part = inst ? this.partOfInst(inst) : undefined;
      if (part) this.setRole(part.id, this.partPick);
      return;
    }
    const hit = this.d.asm.faceAt(cx, cy);
    if (!hit) return;
    const part = this.partOfInst(hit.inst);
    if (!part) return;
    if (!this.allowed(part.s.role, this.role)) {
      this.notice =
        part.s.role === "out" ? `${part.name} is left out of the study.` : part.s.role === "spring" ? `${part.name} is a spring: its faces take no role.` : `${part.name} is rigid: the heat study runs in the elastic parts.`;
      this.render();
      return;
    }
    this.notice = "";
    const key = faceKey(hit.inst, hit.face);
    this.faceOf.set(key, hit);
    this.toggleFace(key);
  }

  /** Give a part a role; faces of its placements that the role does not allow leave the study. */
  setRole(partId: string, role: PartRole): void {
    this.setRoles([partId], role);
  }

  /** Give parts one role, as setRole does. */
  private setRoles(partIds: string[], role: PartRole): void {
    const ids = new Set(partIds);
    const mine = new Set<string>();
    for (const part of this.parts()) {
      if (!ids.has(part.id)) continue;
      part.s.role = role;
      for (const q of part.placements) mine.add(q.id);
    }
    if (!mine.size) return;
    for (const [r, set] of Object.entries(this.faces) as [Role, Set<string>][])
      for (const key of [...set]) if (mine.has(this.faceOf.get(key)!.inst) && !this.allowed(role, r)) set.delete(key);
    this.loose = [];
    this.notice = "";
    this.error = "";
    this.paintFaces();
    this.render();
  }

  protected paintFaces(): void {
    if (!this.active || this.result) {
      this.d.asm.setMarks([]);
      return;
    }
    const marks: { inst: string; face: FaceMeta | null; color: string }[] = [];
    for (const p of this.parts()) if (p.s.role !== "solid") for (const q of p.placements) marks.push({ inst: q.id, face: null, color: PART_COLOR[p.s.role] });
    for (const r of this.paintOrder())
      for (const key of this.faces[r]) {
        const f = this.faceOf.get(key);
        if (f) marks.push({ inst: f.inst, face: f.face, color: ROLE_COLOR[r] });
      }
    if (this.hoverMark) marks.push(this.hoverMark);
    // An empty list ends the marks of the study: the assembly's own marks come back. A study with nothing marked keeps one invisible mark.
    this.d.asm.setMarks(marks.length ? marks : [{ inst: "", face: null, color: "#000000" }]);
  }

  protected box(): { min: V3; max: V3 } | null {
    return this.d.asm.box();
  }

  protected autoSizeText(): string {
    const f = this.meshFactor();
    return f === 1 ? "from the thickness of each part" : `from the thickness of each part, times ${f === 0.5 ? "½" : f}`;
  }

  /** The parts in the study (not left out). */
  private studied() {
    return this.parts().filter((p) => p.s.role !== "out");
  }

  protected materialMissing(): string {
    const parts = this.studied();
    if (!parts.some((p) => p.s.role === "solid" || p.s.role === "rigid")) return "Make parts elastic or rigid: click a part role above, then the parts.";
    const { mech, thermal } = this;
    const modes = this.kind === "modes";
    // The mass is needed for gravity and for the modes.
    const needs = modes ? "The modes need" : mech && this.gravity ? "Gravity needs" : "";
    this.springToFix = null;
    if (!(num(this.gap) >= 0)) return "Enter the distance at which parts touch.";
    if (this.rigidGap.trim() && !(num(this.rigidGap) >= 0)) return "Enter the distance within which rigid parts join, or clear the field.";
    for (const p of parts) {
      const s = p.s;
      if (s.role === "solid") {
        if (mech && !(num(s.E) > 0)) return `Enter Young's modulus of ${p.name}.`;
        const nu = num(s.nu);
        if (mech && !(nu >= 0 && nu < 0.5)) return `Poisson's ratio of ${p.name} lies between 0 and 0.5.`;
        if (needs && !(num(s.density) > 0)) return `${needs} the density of ${p.name}.`;
        if (thermal && !(num(s.k) > 0)) return `Enter the thermal conductivity of ${p.name}.`;
        if (thermal && mech && !(num(s.cte) >= 0)) return `Enter the thermal expansion of ${p.name}.`;
      }
      if (s.role === "rigid" && needs && !(num(s.mass) >= 0) && !(num(s.density) > 0)) return `${needs} the mass of ${p.name}.`;
      if (s.role === "spring" && mech && !(num(s.axial) > 0 && num(s.shear) > 0) && !(num(s.E) > 0)) {
        this.springToFix = p.id;
        return `Enter the stiffness of the spring ${p.name} (open the part's row in the list), or leave the part out.`;
      }
    }
    return "";
  }

  /** The distance within which rigid parts move as one, mm: at least the gap. */
  private rigidGapValue(): number {
    const g = num(this.gap);
    return this.rigidGap.trim() && num(this.rigidGap) > g ? num(this.rigidGap) : g;
  }

  protected fixOf(note: "missing" | "error"): { label: string; title: string; run: () => void } | null {
    if (note === "error") {
      const loose = this.loose;
      return loose.length ? { label: "leave out", title: loose.length === 1 ? "Leave this part out of the study" : "Leave these parts out of the study", run: () => this.setRoles(loose, "out") } : null;
    }
    this.springToFix = null;
    this.missing();
    const id = this.springToFix;
    return id ? { label: "leave out", title: "Leave this part out of the study", run: () => this.setRoles([id], "out") } : null;
  }

  /**
   * Each part must reach a held face through the parts it touches, or nothing holds it. The solve finds that too, but
   * only after the parts are meshed, which can take minutes; this looks at the meshes shown and takes a second. A
   * spring counts as held, since one that touches parts on one side only is held on the other.
   */
  private checkHeld(parts: (StudyPart & { s: PartSettings })[]): void {
    const places = parts.flatMap((p) => p.placements.map((q) => ({ inst: q.id, part: p })));
    const groups = this.d.asm.touchGroups(places.map((q) => q.inst), num(this.gap));
    // Rigid parts within the larger distance for rigid parts join too: their groups merge.
    const rigidGap = this.rigidGapValue();
    if (rigidGap > num(this.gap)) {
      const rigid = places.flatMap((q, k) => (q.part.s.role === "rigid" ? [k] : []));
      const sub = this.d.asm.touchGroups(rigid.map((k) => places[k].inst), rigidGap);
      const up = new Map<number, number>();
      const find = (g: number): number => (up.has(g) ? find(up.get(g)!) : g);
      const first = new Map<number, number>();
      rigid.forEach((k, n) => {
        if (sub[n] < 0 || groups[k] < 0) return;
        const other = first.get(sub[n]);
        if (other === undefined) first.set(sub[n], groups[k]);
        else if (find(other) !== find(groups[k])) up.set(find(groups[k]), find(other));
      });
      for (let k = 0; k < groups.length; k++) if (groups[k] >= 0) groups[k] = find(groups[k]);
    }
    const heldInsts = new Set([...this.faces.hold].map((key) => this.faceOf.get(key)?.inst));
    const held = new Set<number>();
    places.forEach((q, k) => {
      if (heldInsts.has(q.inst) || q.part.s.role === "spring") held.add(groups[k]);
    });
    const loose = [...new Set(places.filter((_, k) => groups[k] >= 0 && !held.has(groups[k])).map((q) => q.part))];
    this.loose = loose.map((p) => p.id);
    if (!loose.length) return;
    const names = loose.map((p) => p.name);
    // Names with commas in them are kept apart by semicolons.
    const sep = names.some((n) => n.includes(",")) ? "; " : ", ";
    const list = names.length > 3 ? `${names.slice(0, 3).join(sep)} and ${names.length - 3} more` : names.join(sep);
    const one = loose.length === 1;
    throw new Error(`Nothing holds ${list}. ${one ? "The part touches" : "These parts touch"} no part that reaches a held face. Hold a face of ${one ? "the part" : "one of the parts"}, or leave ${one ? "the part" : "the parts"} out.`);
  }

  /** A note on the last click in the view, such as a face of a part left out. */
  protected noticeRows(): HTMLElement[] {
    return this.notice ? [h("div", { class: "fenext" }, this.notice)] : [];
  }

  /** The buttons of the part roles: a click on one makes clicks in the view give parts that role. */
  private partRoleRows(): HTMLElement[] {
    const btn = (r: PartRole, label: string, title: string) =>
      h(
        "button",
        { class: `ferole${this.partPick === r ? " on" : ""}`, title, onclick: () => { this.partPick = this.partPick === r ? null : r; this.notice = ""; this.render(); } },
        h("span", { class: "feswatch", style: r === "solid" ? "border: 1px solid var(--line)" : `background: ${PART_COLOR[r]}` }),
        label,
      );
    const rows = [
      h(
        "div",
        { class: "feroles" },
        btn("solid", "Elastic", "Meshed parts that bend; elastic parts that touch are bonded where they touch"),
        btn("rigid", "Rigid", "Parts that move as a whole, carrying the parts they touch (a lens, a camera); rigid parts that touch move as one"),
        btn("spring", "Spring", "Parts that join the parts on their two sides with a stiffness along the line between the sides and across that line (a rubber mount)"),
        btn("out", "Out", "Parts left out of the study"),
      ),
    ];
    if (this.partPick) rows.push(h("div", { class: "fehint" }, this.partPick === "out" ? "Parts clicked in the view are left out." : `Parts clicked in the view become ${PART_WORD[this.partPick]}.`));
    return rows;
  }

  /** The parts, each with its role; the fields of the open part. */
  protected materialRows(): HTMLElement[] {
    const order: PartRole[] = ["solid", "rigid", "spring", "out"];
    const parts = this.parts().sort((a, b) => order.indexOf(a.s.role) - order.indexOf(b.s.role) || a.name.localeCompare(b.name));
    const list = h("div", { class: "feparts" });
    const { mech, thermal } = this;
    for (const p of parts) {
      const s = p.s;
      const sel = h("select", { class: "fefield", title: "The role of the part in the study" }, ...order.map((r) => h("option", { value: r, selected: r === s.role }, PART_WORD[r])));
      sel.addEventListener("change", () => this.setRole(p.id, sel.value as PartRole));
      const open = this.openPart === p.id;
      const name = h(
        "button",
        { class: "fepart", title: open ? "Close the values of the part" : "The values of the part in the study", onclick: () => { this.openPart = open ? null : p.id; this.render(); } },
        h("span", { class: `fechev${open ? " open" : ""}`, html: s.role === "out" ? "" : ICONS.caret }),
        h("span", { class: "feswatch", style: s.role === "solid" ? "border: 1px solid var(--line)" : `background: ${PART_COLOR[s.role]}` }),
        h("span", { class: "fepname" }, p.placements.length > 1 ? `${p.name} ×${p.placements.length}` : p.name),
      );
      list.append(h("div", { class: "mrow" }, name, sel));
      if (!open || s.role === "out") continue;
      const sub = h("div", { class: "fesub" });
      list.append(sub);
      const f = (label: string, key: Exclude<keyof PartSettings, "role">, title: string, placeholder = "") => {
        const el = this.field(s[key], (v) => (s[key] = v), title);
        if (placeholder) el.placeholder = placeholder;
        return this.line(label, el);
      };
      if (p.material) sub.append(h("div", { class: "mnote" }, p.material.name));
      if (s.role === "solid") {
        if (mech || !thermal) {
          sub.append(f("Young's modulus, GPa", "E", "Young's modulus, GPa"), f("Poisson's ratio", "nu", "Poisson's ratio"), f("density, g/cm³", "density", "Density, g/cm³: the mass for gravity and for the modes"));
        }
        if (thermal) sub.append(f("conductivity, W/(m·K)", "k", "Thermal conductivity, W/(m·K)"));
        if (thermal && mech) sub.append(f("expansion, 10⁻⁶/K", "cte", "Linear thermal expansion, 10⁻⁶ per kelvin"));
      } else if (s.role === "rigid") {
        const fromDensity = num(s.density) > 0 && p.volume > 0 ? (num(s.density) * p.volume) / 1e6 : NaN;
        sub.append(f("mass, kg", "mass", "The mass of one placement of the part, kg. Empty: from the density and the volume", Number.isFinite(fromDensity) ? fmtSet([fromDensity])[0] : ""));
      } else if (s.role === "spring") {
        sub.append(
          f("along, N/mm", "axial", "The stiffness along the line between the two sides of the spring, N/mm. Empty: Young's modulus times the volume over the length squared", num(s.E) > 0 ? "from E" : ""),
          f("across, N/mm", "shear", "The stiffness across the line between the two sides, N/mm. Empty: a third of the stiffness along the line", num(s.E) > 0 ? "from E" : ""),
        );
        if (!(num(s.axial) > 0)) sub.append(f("Young's modulus, GPa", "E", "Young's modulus of the spring's material, GPa, for the stiffness when none is given"));
      }
    }
    const rigidField = this.field(this.rigidGap, (v) => (this.rigidGap = v), "Rigid parts this close or closer move as one body, as a camera on a rotator does where the envelopes keep a clearance. Elastic parts still bond within the distance above. Empty: the distance above");
    rigidField.placeholder = "same";
    return [
      ...this.partRoleRows(),
      list,
      this.line("parts touch within, mm", this.field(this.gap, (v) => (this.gap = v), "Parts this close or closer touch: they are bonded, carried or joined there")),
      this.line("rigid parts join within, mm", rigidField),
    ];
  }

  protected async run(): Promise<ShownResult> {
    const solver = this.solverOptions();
    const parts = this.studied();
    const t0 = performance.now();
    this.loose = [];
    if (this.mech) this.checkHeld(parts);
    await this.d.asm.prepare(parts.map((p) => p.id));
    // The faces of the study, part by part.
    const instPart = new Map<string, number>();
    const placements: AsmStudy["placements"] = [];
    const placeIndex = new Map<string, number>();
    parts.forEach((p, k) => {
      for (const q of p.placements) {
        instPart.set(q.id, k);
        placeIndex.set(q.id, placements.length);
        placements.push({ name: q.name, part: k, pos: q.pos, quat: q.quat });
      }
    });
    const wanted: { inst: string; face: FaceMeta }[][] = parts.map(() => []);
    const slot = new Map<string, number>(); // face key to its place in wanted[part]
    for (const role of this.usedRoles())
      for (const key of this.faces[role]) {
        const f = this.faceOf.get(key);
        const k = f ? instPart.get(f.inst) : undefined;
        if (!f || k === undefined) throw new Error("A face of the study is on a part no longer in the study: clear the faces and pick them again");
        const pk = `${k}\u0001${f.face.id}`;
        if (!slot.has(pk)) {
          slot.set(pk, wanted[k].length);
          wanted[k].push(f);
        }
      }
    const got = await this.d.kernel.feAsmInput(parts.map((p, k) => ({ key: p.id, name: p.name, faces: wanted[k].map((w) => ({ type: w.face.type, c: w.face.c, n: w.face.n, area: w.face.area, axis: w.face.axis })) })));
    const at = (key: string): AsmFace => {
      const f = this.faceOf.get(key)!;
      const k = instPart.get(f.inst)!;
      return { at: placeIndex.get(f.inst)!, face: got[k].places[slot.get(`${k}\u0001${f.face.id}`)!] };
    };
    const list = (s: Set<string>) => [...s].map(at);
    const f = this.faces;
    const mech = this.mech;
    const thermal = this.thermal;
    const modes = this.kind === "modes";
    const value = (x: string) => (num(x) > 0 ? num(x) : undefined);
    const study: AsmStudy = {
      parts: parts.map((p, k): AsmPartStudy => {
        const s = p.s;
        const base = { key: p.id, name: p.name, brep: got[k].brep, role: s.role as AsmPartStudy["role"], density: value(s.density) };
        if (s.role === "solid") {
          const auto = autoSizeOf(p);
          return { ...base, E: num(s.E) * 1000, nu: num(s.nu), size: this.size ?? auto * this.meshFactor(), conductivity: value(s.k), expansion: num(s.cte) || 0 };
        }
        if (s.role === "rigid") return { ...base, mass: num(s.mass) >= 0 ? num(s.mass) : undefined };
        return { ...base, E: value(s.E) ? num(s.E) * 1000 : undefined, axial: value(s.axial), shear: value(s.shear) };
      }),
      placements,
      gap: num(this.gap),
      rigidGap: this.rigidGapValue(),
      gravity: this.gravityVector(),
      fixed: mech ? list(f.hold) : [],
      loads: !modes && mech && f.load.size && this.force.some((x) => x !== 0) ? [{ faces: list(f.load), force: this.force.slice() as V3 }] : [],
      probes: [...f.probe].map((key) => [at(key)]),
      modes: modes ? num(this.modeCount) : undefined,
      solver,
      heat: thermal
        ? {
            ref: num(this.ref) || 0,
            temps: f.temp.size ? [{ faces: list(f.temp), T: num(this.tempT) }] : [],
            heats: f.heat.size ? [{ faces: list(f.heat), power: num(this.power) }] : [],
            cools: f.cool.size ? [{ faces: list(f.cool), h: num(this.filmH), T: num(this.air) }] : [],
            coolRest: this.coolRest ? { h: num(this.filmH), T: num(this.air) } : null,
          }
        : null,
    };
    try {
      const r = await this.d.kernel.feAsmSolve(study, this.progress);
      return { ...r, wall: performance.now() - t0 };
    } catch (err: any) {
      // Parts that nothing holds, found after meshing: the note offers to leave them out.
      if (Array.isArray(err?.loose)) this.loose = [...new Set((err.loose as number[]).map((i) => parts[placements[i]?.part]?.id).filter((id): id is string => !!id))];
      throw err;
    }
  }

  protected extraResultRows(): HTMLElement[] {
    const r = this.result!;
    const row = (label: string, text: string, title?: string) => h("div", { class: "mrow", title }, h("span", { class: "mlab" }, label), h("span", { class: "mval" }, text));
    const rows: HTMLElement[] = [];
    if (r.model) {
      const m = r.model;
      const words = [`${m.solids} elastic`, m.bodies ? `${m.bodies} rigid bod${m.bodies === 1 ? "y" : "ies"}` : "", m.springs ? `${m.springs} spring${m.springs === 1 ? "" : "s"}` : ""].filter(Boolean);
      rows.push(row("model", words.join(", "), `${m.bonded.toLocaleString("en-US")} nodes bonded where elastic parts touch. Rigid parts that touch count as one body, with the joints at the sides of the springs.`));
    }
    if (r.springs?.length) {
      const ks = r.springs.map((s) => s.axial);
      const lo = Math.min(...ks), hi = Math.max(...ks);
      const text = lo === hi ? `${fmtNum(lo, 3)} N/mm` : `${fmtNum(lo, 3)} to ${fmtNum(hi, 3)} N/mm`;
      const ground = r.springs.filter((s) => s.ground).length;
      rows.push(row("springs, along", text, ground ? `${ground} of the springs touch parts on one side only: their other side is held` : "The stiffness of the springs along the line between their two sides"));
    }
    return rows;
  }

  /** Settings for the tests and for Claude: also the role and the values of a part, and the distance at which parts touch. */
  set(o: Parameters<StudyTool<string>["set"]>[0] & { gap?: number; rigidGap?: number | null; part?: { id: string; role?: PartRole; E?: number; nu?: number; density?: number; conductivity?: number; expansion?: number; mass?: number; axial?: number; shear?: number } }): void {
    if (o.gap !== undefined) this.gap = String(o.gap);
    if (o.rigidGap !== undefined) this.rigidGap = o.rigidGap === null ? "" : String(o.rigidGap);
    if (o.part) {
      this.parts();
      const s = this.settings.get(o.part.id);
      if (s) {
        const text: [keyof NonNullable<typeof o.part>, Exclude<keyof PartSettings, "role">][] = [
          ["E", "E"],
          ["nu", "nu"],
          ["density", "density"],
          ["conductivity", "k"],
          ["expansion", "cte"],
          ["mass", "mass"],
          ["axial", "axial"],
          ["shear", "shear"],
        ];
        for (const [from, to] of text) if (o.part[from] !== undefined) s[to] = String(o.part[from]);
        if (o.part.role) this.setRole(o.part.id, o.part.role);
      }
    }
    super.set(o);
  }

  /** A face of a placement, by the face's metadata, for the tests and for Claude. */
  faceOn(inst: string, face: FaceMeta, role: Role = this.role): void {
    const key = faceKey(inst, face);
    this.faceOf.set(key, { inst, face });
    this.toggleFace(key, role);
  }

  /** The parts with their roles, for the tests. */
  partRoles(): { id: string; name: string; role: PartRole }[] {
    return this.parts().map((p) => ({ id: p.id, name: p.name, role: p.s.role }));
  }
}
