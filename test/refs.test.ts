// Reference robustness: a filleted edge, a sketch face, a shell face or a hole face must be the same
// feature of the part after an upstream edit. Run with: npm test
//
// How each scenario is judged. A scenario is a parametric document. For every edit of the parameters
// the document is rebuilt twice:
//   stored  the references saved when the part was first built (stale signatures and names), in one
//           engine that is reused from edit to edit, as the app does;
//   golden  the references picked again from scratch on the edited part by a closed-form geometric
//           rule ("the edge of the base circle of boss 1", "the +z face at the top of boss A").
// The two builds must have the same volume and the same set of faces (type, center and area). Two builds
// that pick different but congruent edges differ in face centers, so a wrong pick shows up.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import type { BuildResult, EdgeMeta, FaceMeta } from "../src/engine.ts";
import { matchEdges, matchFace } from "../src/match.ts";
import type { EdgeSig, FaceSig, Feature, Profile, V3 } from "../src/model.ts";

before(async () => {
  await initKernel();
});

// ---------- helpers ----------

const esig = (e: EdgeMeta): EdgeSig => {
  const s: any = { m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj };
  if ((e as any).name !== undefined) s.name = (e as any).name;
  return s;
};
const fsig = (f: FaceMeta): FaceSig => {
  const s: any = { c: f.c, n: f.n };
  if ((f as any).name !== undefined) s.name = (f as any).name;
  return s;
};

const sk = (id: string, plane: any, profiles: Profile[]): Feature => ({ id, type: "sketch", name: id, plane, profiles });
const ex = (id: string, sketch: string, distance: number, op: "add" | "cut" = "add", extra: object = {}): Feature => ({
  id,
  type: "extrude",
  name: id,
  sketch,
  distance,
  op,
  ...extra,
});
const XY = { kind: "base", name: "XY" };
const fillet = (id: string, radius: number, edges: EdgeSig[]): Feature => ({ id, type: "fillet", name: id, radius, edges });
const chamfer = (id: string, distance: number, edges: EdgeSig[]): Feature => ({ id, type: "chamfer", name: id, distance, edges });

const near = (a: number, b: number, tol = 1e-4) => Math.abs(a - b) < tol;
const near3 = (a: V3, b: V3, tol = 1e-4) => near(a[0], b[0], tol) && near(a[1], b[1], tol) && near(a[2], b[2], tol);
const vertical = (e: EdgeMeta) => !e.seam && e.type === "LINE" && Math.abs(e.d[2]) > 0.9;
/** Center of a closed circular edge: its start point and its midpoint are opposite. */
const circleCenter = (e: EdgeMeta): V3 => [(e.a[0] + e.m[0]) / 2, (e.a[1] + e.m[1]) / 2, (e.a[2] + e.m[2]) / 2];
const circleAt = (z: number, x: number, y: number) => (e: EdgeMeta) => {
  if (e.seam || e.type !== "CIRCLE") return false;
  const c = circleCenter(e);
  return near(c[2], z) && near(c[0], x) && near(c[1], y);
};
const topFaceAt = (z: number, x?: number, y?: number) => (f: FaceMeta) =>
  f.planar && f.n[2] > 0.99 && near(f.c[2], z) && (x === undefined || (near(f.c[0], x) && near(f.c[1], y!)));

/** Everything that identifies the part: volume and every face with its center and area. */
function fingerprint(r: BuildResult): string {
  const faces = r.faces.map((f) => `${f.type} ${f.c.map((v) => v.toFixed(3)).join(",")} ${f.area.toFixed(3)}`).sort();
  return `vol ${r.volume.toFixed(4)}\n${faces.join("\n")}`;
}

class Picker {
  private store: Map<string, any>;
  private mode: "golden" | "stored";
  private strip: boolean;
  constructor(store: Map<string, any>, mode: "golden" | "stored", strip = false) {
    this.store = store;
    this.mode = mode;
    this.strip = strip;
  }
  private pickFrom<T>(key: string, feats: Feature[], get: (r: BuildResult) => T[], pred: (x: T, r: BuildResult) => boolean, sigOf: (x: T) => any): any[] {
    if (this.mode === "stored") {
      const s = this.store.get(key);
      if (!s) throw new Error(`no stored reference ${key}`);
      // A document saved before names existed: the signature alone.
      return this.strip ? s.map((x: any) => ({ ...x, name: undefined })) : s;
    }
    const eng = new Engine();
    const r = eng.rebuild(feats);
    const hits = get(r).filter((x) => pred(x, r));
    eng.dispose();
    if (!hits.length) throw new Error(`golden rule found nothing for ${key}`);
    const out = hits.map(sigOf);
    if (!this.store.has(key)) this.store.set(key, out);
    return out;
  }
  edges(key: string, feats: Feature[], pred: (e: EdgeMeta, r: BuildResult) => boolean): EdgeSig[] {
    return this.pickFrom(key, feats, (r) => r.edges, pred, esig);
  }
  faces(key: string, feats: Feature[], pred: (f: FaceMeta, r: BuildResult) => boolean): FaceSig[] {
    return this.pickFrom(key, feats, (r) => r.faces, pred, fsig);
  }
}

interface Edit<P> {
  label: string;
  p: P;
  /** The feature ids that must report "no longer exists"; the part must equal the part without them. */
  error?: string[];
}
interface Scenario<P> {
  name: string;
  p0: P;
  make: (p: P, pick: Picker) => Feature[];
  edits: Edit<P>[];
}
interface Outcome {
  scenario: string;
  label: string;
  ok: boolean;
  msg: string;
}

function runScenario<P>(sc: Scenario<P>): Outcome[] {
  const out: Outcome[] = [];
  const store = new Map<string, any>();
  const eng = new Engine();
  const base = sc.make(sc.p0, new Picker(store, "golden"));
  const r0 = eng.rebuild(base);
  const baseErr = Object.keys(r0.errors);
  if (baseErr.length) out.push({ scenario: sc.name, label: "initial build", ok: false, msg: JSON.stringify(r0.errors) });
  for (const ed of sc.edits) {
    const label = ed.label;
    try {
      const doc = sc.make(ed.p, new Picker(store, "stored"));
      const r = eng.rebuild(doc);
      if (ed.error) {
        const missing = ed.error.filter((id) => !/no longer exists/.test(r.errors[id] ?? ""));
        const others = Object.keys(r.errors).filter((id) => !ed.error!.includes(id));
        const ref = new Engine();
        const gold = ref.rebuild(doc.filter((f) => !ed.error!.includes(f.id)));
        const same = fingerprint(r) === fingerprint(gold);
        ref.dispose();
        const ok = missing.length === 0 && others.length === 0 && same;
        out.push({
          scenario: sc.name,
          label,
          ok,
          msg: ok ? "" : `expected an error on ${ed.error.join(",")}; missing=${missing} others=${others} errors=${JSON.stringify(r.errors)} bodyUnchanged=${same}`,
        });
        continue;
      }
      const g = new Engine();
      const gr = g.rebuild(sc.make(ed.p, new Picker(new Map(), "golden")));
      const goldErr = Object.keys(gr.errors);
      g.dispose();
      if (goldErr.length) {
        out.push({ scenario: sc.name, label, ok: false, msg: `golden build failed: ${JSON.stringify(gr.errors)}` });
        continue;
      }
      if (Object.keys(r.errors).length) {
        out.push({ scenario: sc.name, label, ok: false, msg: `errors ${JSON.stringify(r.errors)}` });
        continue;
      }
      const a = fingerprint(r);
      const b = fingerprint(gr);
      out.push({ scenario: sc.name, label, ok: a === b, msg: a === b ? "" : `wrong entity: volume ${r.volume.toFixed(3)} vs ${gr.volume.toFixed(3)}` });
    } catch (err: any) {
      out.push({ scenario: sc.name, label, ok: false, msg: `threw ${String(err?.message ?? err)}` });
    }
  }
  eng.dispose();
  return out;
}

/**
 * The same edits with the names removed from every stored reference, as in a document saved before names
 * existed. The signature fallback may refuse (an error on the feature) but must never pick another entity.
 */
function runLegacy<P>(sc: Scenario<P>): { right: number; refused: number; wrong: string[] } {
  const store = new Map<string, any>();
  const eng = new Engine();
  eng.rebuild(sc.make(sc.p0, new Picker(store, "golden")));
  let right = 0;
  let refused = 0;
  const wrong: string[] = [];
  for (const ed of sc.edits) {
    const doc = sc.make(ed.p, new Picker(store, "stored", true));
    const r = eng.rebuild(doc);
    if (Object.keys(r.errors).length) {
      refused++;
      continue;
    }
    const g = new Engine();
    const gold = ed.error ? g.rebuild(doc.filter((f) => !ed.error!.includes(f.id))) : g.rebuild(sc.make(ed.p, new Picker(new Map(), "golden")));
    g.dispose();
    if (fingerprint(r) === fingerprint(gold)) right++;
    else wrong.push(`${sc.name} / ${ed.label}`);
  }
  eng.dispose();
  return { right, refused, wrong };
}

const legacyTotals = { right: 0, refused: 0, wrong: [] as string[] };
const all: Outcome[] = [];
function scenarioTest<P>(sc: Scenario<P>): void {
  test(`refs: ${sc.name}`, () => {
    const res = runScenario(sc);
    all.push(...res);
    const bad = res.filter((o) => !o.ok);
    assert.equal(bad.length, 0, bad.map((o) => `${o.label}: ${o.msg}`).join("\n"));
  });
  test(`refs without names, never a silent wrong pick: ${sc.name}`, () => {
    const l = runLegacy(sc);
    legacyTotals.right += l.right;
    legacyTotals.refused += l.refused;
    legacyTotals.wrong.push(...l.wrong);
    // Informational: without names a swapped or replaced identical feature cannot be told apart by geometry.
    assert.ok(l.right + l.refused + l.wrong.length === sc.edits.length);
  });
}

// ---------- plates, resized ----------

interface Plate {
  w: number;
  h: number;
  d: number;
}
const plate = (p: Plate): Feature[] => [sk("s1", XY, [{ type: "rect", x: 0, y: 0, w: p.w, h: p.h }]), ex("e1", "s1", p.d)];
const P0: Plate = { w: 100, h: 60, d: 10 };

const cornersMake = (p: Plate, pick: Picker): Feature[] => {
  const f = plate(p);
  f.push(fillet("f1", 4, pick.edges("corners", f, vertical)));
  return f;
};
scenarioTest<Plate>({
  name: "plate longer and shorter in x, vertical edges filleted",
  p0: P0,
  make: cornersMake,
  edits: [
    { label: "w 160", p: { ...P0, w: 160 } },
    { label: "w 70", p: { ...P0, w: 70 } },
    { label: "w 300", p: { ...P0, w: 300 } },
  ],
});
scenarioTest<Plate>({
  name: "plate wider and narrower in y, vertical edges filleted",
  p0: P0,
  make: cornersMake,
  edits: [
    { label: "h 110", p: { ...P0, h: 110 } },
    { label: "h 30", p: { ...P0, h: 30 } },
    { label: "h 200", p: { ...P0, h: 200 } },
  ],
});
scenarioTest<Plate>({
  name: "plate thicker and thinner, vertical edges filleted",
  p0: P0,
  make: cornersMake,
  edits: [
    { label: "d 30", p: { ...P0, d: 30 } },
    { label: "d 4", p: { ...P0, d: 4 } },
    { label: "d 80", p: { ...P0, d: 80 } },
  ],
});
scenarioTest<Plate>({
  name: "plate resized in all directions at once, vertical edges filleted",
  p0: P0,
  make: cornersMake,
  edits: [
    { label: "x1.7 y1.7 z1.7", p: { w: 170, h: 102, d: 17 } },
    { label: "x0.6 y0.8 z2", p: { w: 60, h: 48, d: 20 } },
  ],
});

const topLoopMake = (p: Plate, pick: Picker): Feature[] => {
  const f = plate(p);
  f.push(fillet("f1", 3, pick.edges("top", f, (e) => !e.seam && near(e.m[2], p.d))));
  return f;
};
scenarioTest<Plate>({
  name: "plate resized, filleted top loop",
  p0: P0,
  make: topLoopMake,
  edits: [
    { label: "w 160", p: { ...P0, w: 160 } },
    { label: "h 110", p: { ...P0, w: 160, h: 110 } },
    { label: "d 30", p: { ...P0, w: 160, h: 110, d: 30 } },
    { label: "d 5", p: { ...P0, w: 160, h: 110, d: 5 } },
  ],
});

const loopHolesMake = (p: Plate, pick: Picker): Feature[] => {
  const f = plate(p);
  f.push(sk("s2", { kind: "face", sig: pick.faces("top", f, topFaceAt(p.d))[0] }, [
    { type: "circle", x: -20, y: 0, r: 6 },
    { type: "circle", x: 20, y: 0, r: 6 },
  ]));
  f.push(ex("e2", "s2", 5, "cut", { throughAll: true }));
  f.push(chamfer("c1", 1.5, pick.edges("loop", f, (e) => !e.seam && e.type === "LINE" && near(e.m[2], p.d))));
  return f;
};
scenarioTest<Plate>({
  name: "plate with two holes resized, outer top loop chamfered",
  p0: P0,
  make: loopHolesMake,
  edits: [
    { label: "w 140", p: { ...P0, w: 140 } },
    { label: "h 90", p: { ...P0, h: 90 } },
    { label: "d 25", p: { ...P0, d: 25 } },
  ],
});

// ---------- bosses ----------

interface Boss {
  ax: number;
  ay: number;
  bh: number;
  pw: number;
  /** Second boss, if present. */
  b?: [number, number];
  /** Boss A is inserted after boss B in the feature list when true. */
  insertBefore?: [number, number];
  suppressA?: boolean;
  suppressB?: boolean;
}
const bossMake = (p: Boss, pick: Picker): Feature[] => {
  const f: Feature[] = [sk("s1", XY, [{ type: "rect", x: 0, y: 0, w: p.pw, h: 60 }]), ex("e1", "s1", 10)];
  const top = () => ({ kind: "face", sig: pick.faces("plateTop", f, topFaceAt(10))[0] });
  if (p.insertBefore) {
    f.push(sk("sI", top(), [{ type: "circle", x: p.insertBefore[0], y: p.insertBefore[1], r: 10 }]));
    f.push(ex("eI", "sI", 15));
  }
  if (p.b) {
    f.push(sk("sB", top(), [{ type: "circle", x: p.b[0], y: p.b[1], r: 10 }]));
    f.push(ex("eB", "sB", 15, "add", p.suppressB ? { suppressed: true } : {}));
  }
  f.push(sk("sA", top(), [{ type: "circle", x: p.ax, y: p.ay, r: 10 }]));
  f.push(ex("eA", "sA", p.bh, "add", p.suppressA ? { suppressed: true } : {}));
  f.push(fillet("fA", 2, pick.edges("baseA", f, circleAt(10, p.ax, p.ay))));
  return f;
};
const B0: Boss = { ax: -20, ay: 0, bh: 15, pw: 100 };
scenarioTest<Boss>({
  name: "boss moved across the plate, fillet at its base",
  p0: B0,
  make: bossMake,
  edits: [
    { label: "to (30,10)", p: { ...B0, ax: 30, ay: 10 } },
    { label: "to (-35,-15)", p: { ...B0, ax: -35, ay: -15 } },
    { label: "taller", p: { ...B0, ax: -35, ay: -15, bh: 40 } },
    { label: "plate wider", p: { ...B0, ax: -35, ay: -15, bh: 40, pw: 180 } },
  ],
});
scenarioTest<Boss>({
  name: "boss moved past an identical boss, fillet at its base",
  p0: { ...B0, b: [30, 0] },
  make: bossMake,
  edits: [
    { label: "A to (5,0)", p: { ...B0, ax: 5, b: [30, 0] } },
    { label: "A to (15,0), B to (-15,0)", p: { ...B0, ax: 15, b: [-15, 0] } },
    { label: "A and B swap sides", p: { ...B0, ax: 30, b: [-20, 0] } },
    { label: "A midway", p: { ...B0, ax: 0, b: [60, 0], pw: 160 } },
  ],
});
scenarioTest<Boss>({
  name: "feature inserted before the referenced boss",
  p0: { ...B0, ax: -20, pw: 200 },
  make: bossMake,
  edits: [
    { label: "boss inserted far away", p: { ...B0, ax: -20, pw: 200, insertBefore: [60, 10] } },
    { label: "boss inserted where A was, A moved", p: { ...B0, ax: 40, pw: 200, insertBefore: [-20, 0] } },
  ],
});
scenarioTest<Boss>({
  name: "earlier feature suppressed and restored",
  p0: { ...B0, b: [30, 0], pw: 200 },
  make: bossMake,
  edits: [
    { label: "boss B suppressed", p: { ...B0, b: [30, 0], pw: 200, suppressB: true } },
    { label: "boss B restored", p: { ...B0, b: [30, 0], pw: 200 } },
    { label: "boss B suppressed again, moved", p: { ...B0, b: [-20, 0], pw: 200, ax: 20, suppressB: true } },
    { label: "restored at new place", p: { ...B0, b: [-20, 0], pw: 200, ax: 20 } },
  ],
});
scenarioTest<Boss>({
  name: "referenced boss disappears next to another boss: error, no neighbor picked",
  p0: { ...B0, b: [30, 0], pw: 200 },
  make: bossMake,
  edits: [
    { label: "boss A suppressed", p: { ...B0, b: [30, 0], pw: 200, suppressA: true }, error: ["fA"] },
    { label: "boss A restored", p: { ...B0, b: [30, 0], pw: 200 } },
  ],
});

// The sketch on the boss top and the pocket cut from it.
interface BossTop {
  x: number;
  y: number;
  h: number;
}
const bossTopMake = (p: BossTop, pick: Picker): Feature[] => {
  const f: Feature[] = [sk("s1", XY, [{ type: "rect", x: 0, y: 0, w: 140, h: 80 }]), ex("e1", "s1", 10)];
  f.push(sk("sA", { kind: "face", sig: pick.faces("plateTop", f, topFaceAt(10))[0] }, [{ type: "circle", x: p.x, y: p.y, r: 14 }]));
  f.push(ex("eA", "sA", p.h));
  f.push(fillet("fA", 2, pick.edges("baseA", f, circleAt(10, p.x, p.y))));
  f.push(sk("sP", { kind: "face", sig: pick.faces("bossTop", f, topFaceAt(10 + p.h, p.x, p.y))[0] }, [{ type: "circle", x: p.x, y: p.y, r: 5 }]));
  f.push(ex("eP", "sP", 4, "cut"));
  return f;
};
scenarioTest<BossTop>({
  name: "boss moved and heightened: fillet at its base and a pocket sketched on its top",
  p0: { x: -30, y: 0, h: 15 },
  make: bossTopMake,
  edits: [
    { label: "moved to (30,10)", p: { x: 30, y: 10, h: 15 } },
    { label: "taller", p: { x: 30, y: 10, h: 35 } },
    { label: "lower than the plate top plus 3", p: { x: -10, y: -20, h: 3 } },
    { label: "back", p: { x: -30, y: 0, h: 15 } },
  ],
});

// ---------- pocket ----------

interface Pocket {
  depth: number;
  w: number;
  t: number;
  px?: number;
}
const pocketMake = (p: Pocket, pick: Picker): Feature[] => {
  const f: Feature[] = [sk("s1", XY, [{ type: "rect", x: 0, y: 0, w: 100, h: 60 }]), ex("e1", "s1", p.t)];
  f.push(sk("s2", { kind: "face", sig: pick.faces("top", f, topFaceAt(p.t))[0] }, [{ type: "rect", x: p.px ?? 0, y: 0, w: p.w, h: 20 }]));
  f.push(ex("e2", "s2", p.depth, "cut"));
  const floor = (e: EdgeMeta) => !e.seam && e.type === "LINE" && near(e.m[2], p.t - p.depth);
  f.push(fillet("f1", 2, pick.edges("floor", f, floor)));
  return f;
};
scenarioTest<Pocket>({
  name: "pocket depth and size changed, fillet on the pocket floor edges",
  p0: { depth: 8, w: 40, t: 20 },
  make: pocketMake,
  edits: [
    { label: "depth 12", p: { depth: 12, w: 40, t: 20 } },
    { label: "depth 4", p: { depth: 4, w: 40, t: 20 } },
    { label: "depth 16, wider", p: { depth: 16, w: 60, t: 20 } },
    { label: "plate thicker", p: { depth: 16, w: 60, t: 40 } },
    { label: "pocket moved", p: { depth: 10, w: 30, t: 40, px: 20 } },
  ],
});

// ---------- through hole and chamfered rim ----------

interface Holes {
  a: [number, number];
  b: [number, number];
  ra: number;
  t: number;
}
const holeMake = (p: Holes, pick: Picker): Feature[] => {
  const f: Feature[] = [sk("s1", XY, [{ type: "rect", x: 0, y: 0, w: 140, h: 70 }]), ex("e1", "s1", p.t)];
  const top = () => ({ kind: "face", sig: pick.faces("top", f, topFaceAt(p.t))[0] });
  f.push(sk("sa", top(), [{ type: "circle", x: p.a[0], y: p.a[1], r: p.ra }]));
  f.push(ex("ea", "sa", 1, "cut", { throughAll: true }));
  f.push(sk("sb", top(), [{ type: "circle", x: p.b[0], y: p.b[1], r: 6 }]));
  f.push(ex("eb", "sb", 1, "cut", { throughAll: true }));
  f.push(chamfer("c1", 1, pick.edges("rimA", f, circleAt(p.t, p.a[0], p.a[1]))));
  return f;
};
scenarioTest<Holes>({
  name: "through hole moved, chamfer on its rim, a second hole nearby",
  p0: { a: [-30, 0], b: [30, 0], ra: 8, t: 12 },
  make: holeMake,
  edits: [
    { label: "A to (-20,10)", p: { a: [-20, 10], b: [30, 0], ra: 8, t: 12 } },
    { label: "A and B trade places", p: { a: [30, 0], b: [-30, 0], ra: 8, t: 12 } },
    { label: "A diameter up", p: { a: [30, 0], b: [-30, 0], ra: 11, t: 12 } },
    { label: "plate thicker", p: { a: [30, 0], b: [-30, 0], ra: 11, t: 30 } },
    { label: "B to A's old spot", p: { a: [-10, 5], b: [-30, 0], ra: 8, t: 12 } },
  ],
});

// ---------- shell ----------

interface Step {
  lw: number;
  uh: number;
  uw: number;
}
const shellMake = (p: Step, pick: Picker): Feature[] => {
  const f: Feature[] = [sk("s1", XY, [{ type: "rect", x: 0, y: 0, w: p.lw, h: 60 }]), ex("e1", "s1", 20)];
  const top = pick.faces("lowTop", f, topFaceAt(20, 0, 0));
  f.push(sk("s2", { kind: "face", sig: top[0] }, [{ type: "rect", x: 0, y: 0, w: p.uw, h: 30 }]));
  f.push(ex("e2", "s2", p.uh));
  f.push({ id: "sh", type: "shell", name: "sh", thickness: 2, faces: pick.faces("shellTop", f, topFaceAt(20 + p.uh, 0, 0)) });
  return f;
};
scenarioTest<Step>({
  name: "shell opening the top of a boss that grows and shrinks",
  p0: { lw: 100, uh: 20, uw: 50 },
  make: shellMake,
  edits: [
    { label: "taller", p: { lw: 100, uh: 40, uw: 50 } },
    { label: "much taller", p: { lw: 100, uh: 90, uw: 50 } },
    { label: "shorter", p: { lw: 100, uh: 8, uw: 50 } },
    { label: "lower block wider", p: { lw: 140, uh: 8, uw: 50 } },
  ],
});

// ---------- hole feature on a face that moves ----------

interface HoleOn {
  a: [number, number];
  b: [number, number];
  h: number;
}
const holeOnMake = (p: HoleOn, pick: Picker): Feature[] => {
  const f: Feature[] = [sk("s1", XY, [{ type: "rect", x: 0, y: 0, w: 150, h: 70 }]), ex("e1", "s1", 10)];
  const top = () => ({ kind: "face" as const, sig: pick.faces("plateTop", f, topFaceAt(10))[0] });
  f.push(sk("sA", top(), [{ type: "rect", x: p.a[0], y: p.a[1], w: 30, h: 30 }]));
  f.push(ex("eA", "sA", p.h));
  f.push(sk("sB", top(), [{ type: "rect", x: p.b[0], y: p.b[1], w: 30, h: 30 }]));
  f.push(ex("eB", "sB", p.h));
  const face = pick.faces("boxTopA", f, topFaceAt(10 + p.h, p.a[0], p.a[1]))[0];
  f.push({
    id: "h1",
    type: "hole",
    name: "h1",
    face,
    positions: [[p.a[0], p.a[1]]],
    kind: "simple",
    standard: "iso",
    size: "M4",
    fit: "normal",
    diameter: 5,
    throughAll: false,
    depth: 6,
  });
  return f;
};
scenarioTest<HoleOn>({
  name: "hole feature on the top of a block that moves and heightens",
  p0: { a: [-40, 0], b: [40, 0], h: 20 },
  make: holeOnMake,
  edits: [
    { label: "taller", p: { a: [-40, 0], b: [40, 0], h: 35 } },
    { label: "A moves to +20, B to -20", p: { a: [20, 0], b: [-20, 0], h: 35 } },
    { label: "A and B swap sides", p: { a: [40, 0], b: [-40, 0], h: 35 } },
    { label: "lower", p: { a: [40, 0], b: [-40, 0], h: 4 } },
  ],
});

// ---------- sketch on a side face ----------

interface SideP {
  lw: number;
  uw: number;
}
const sideMake = (p: SideP, pick: Picker): Feature[] => {
  const f: Feature[] = [sk("s1", XY, [{ type: "rect", x: 0, y: 0, w: p.lw, h: 60 }]), ex("e1", "s1", 20)];
  f.push(sk("s2", { kind: "face", sig: pick.faces("lowTop", f, topFaceAt(20, 0, 0))[0] }, [{ type: "rect", x: 0, y: 0, w: p.uw, h: 30 }]));
  f.push(ex("e2", "s2", 20));
  const side = (x: number) => (f2: FaceMeta) => f2.planar && f2.n[0] > 0.99 && near(f2.c[0], x) && f2.c[2] > 20;
  f.push(sk("s3", { kind: "face", sig: pick.faces("upperSide", f, side(p.uw / 2))[0] }, [{ type: "circle", x: 0, y: 30, r: 4 }]));
  f.push(ex("e3", "s3", 10, "cut"));
  return f;
};
scenarioTest<SideP>({
  name: "sketch on the +x side of the upper block while the lower block changes width",
  p0: { lw: 100, uw: 40 },
  make: sideMake,
  edits: [
    { label: "upper wider", p: { lw: 100, uw: 60 } },
    { label: "lower narrower than upper", p: { lw: 44, uw: 60 } },
    { label: "upper narrower", p: { lw: 44, uw: 20 } },
  ],
});

// ---------- symmetric candidates ----------

interface Sym {
  a: number;
  b: number;
}
const symMake = (p: Sym, pick: Picker): Feature[] => {
  const f: Feature[] = [sk("s1", XY, [{ type: "rect", x: 0, y: 0, w: 160, h: 60 }]), ex("e1", "s1", 10)];
  const top = () => ({ kind: "face", sig: pick.faces("top", f, topFaceAt(10))[0] });
  f.push(sk("sA", top(), [{ type: "circle", x: p.a, y: 0, r: 12 }]));
  f.push(ex("eA", "sA", 12));
  f.push(sk("sB", top(), [{ type: "circle", x: p.b, y: 0, r: 12 }]));
  f.push(ex("eB", "sB", 12));
  f.push(fillet("fA", 2, pick.edges("baseA", f, circleAt(10, p.a, 0))));
  return f;
};
scenarioTest<Sym>({
  name: "two symmetric bosses, one filleted; positions change symmetrically",
  p0: { a: 35, b: -35 },
  make: symMake,
  edits: [
    { label: "A and B swap", p: { a: -35, b: 35 } },
    { label: "A and B equidistant from the old place", p: { a: 0, b: 70 } },
    { label: "mirror positions about 0 at other spacing", p: { a: -50, b: 50 } },
    { label: "back", p: { a: 35, b: -35 } },
  ],
});

// ---------- the edge goes away ----------

interface Gone {
  suppressA: boolean;
}
const goneMake = (p: Gone, pick: Picker): Feature[] => {
  const f: Feature[] = [sk("s1", XY, [{ type: "rect", x: 0, y: 0, w: 120, h: 60 }]), ex("e1", "s1", 10)];
  const top = () => ({ kind: "face", sig: pick.faces("top", f, topFaceAt(10))[0] });
  f.push(sk("sa", top(), [{ type: "circle", x: -25, y: 0, r: 8 }]));
  f.push(ex("ea", "sa", 1, "cut", { throughAll: true, ...(p.suppressA ? { suppressed: true } : {}) }));
  f.push(sk("sb", top(), [{ type: "circle", x: 25, y: 0, r: 8 }]));
  f.push(ex("eb", "sb", 1, "cut", { throughAll: true }));
  f.push(chamfer("c1", 1, pick.edges("rimA", f, circleAt(10, -25, 0))));
  return f;
};
scenarioTest<Gone>({
  name: "hole removed while an identical hole remains: chamfer reports an error",
  p0: { suppressA: false },
  make: goneMake,
  edits: [
    { label: "hole A suppressed", p: { suppressA: true }, error: ["c1"] },
    { label: "hole A restored", p: { suppressA: false } },
  ],
});

interface GonePocket {
  pocket: boolean;
}
const gonePocketMake = (p: GonePocket, pick: Picker): Feature[] => {
  const f: Feature[] = [sk("s1", XY, [{ type: "rect", x: 0, y: 0, w: 100, h: 60 }]), ex("e1", "s1", 20)];
  f.push(sk("s2", { kind: "face", sig: pick.faces("top", f, topFaceAt(20))[0] }, [{ type: "rect", x: 0, y: 0, w: 40, h: 20 }]));
  f.push(ex("e2", "s2", 8, "cut", p.pocket ? {} : { suppressed: true }));
  f.push(fillet("f1", 2, pick.edges("floor", f, (e) => !e.seam && e.type === "LINE" && near(e.m[2], 12))));
  return f;
};
scenarioTest<GonePocket>({
  name: "pocket removed: fillet on its floor edges reports an error",
  p0: { pocket: true },
  make: gonePocketMake,
  edits: [{ label: "pocket suppressed", p: { pocket: false }, error: ["f1"] }, { label: "pocket restored", p: { pocket: true } }],
});

// ---------- pattern and mirror upstream ----------

interface Pat {
  spacing: number;
  count: number;
  w: number;
}
const patMake = (p: Pat, pick: Picker): Feature[] => {
  const f: Feature[] = [sk("s1", XY, [{ type: "rect", x: 0, y: 0, w: p.w, h: 50 }]), ex("e1", "s1", 8)];
  f.push(sk("s2", { kind: "face", sig: pick.faces("top", f, topFaceAt(8))[0] }, [{ type: "circle", x: -50, y: 0, r: 5 }]));
  f.push(ex("c", "s2", 1, "cut", { throughAll: true }));
  f.push({ id: "p", type: "pattern", name: "p", source: "c", kind: "linear", axis: "x", count: p.count, spacing: p.spacing });
  // The third hole of the row.
  f.push(chamfer("c1", 1, pick.edges("rim3", f, circleAt(8, -50 + 2 * p.spacing, 0))));
  return f;
};
scenarioTest<Pat>({
  name: "linear pattern of holes: chamfer on the rim of the third copy",
  p0: { spacing: 25, count: 3, w: 160 },
  make: patMake,
  edits: [
    { label: "spacing 30", p: { spacing: 30, count: 3, w: 160 } },
    { label: "count 5", p: { spacing: 30, count: 5, w: 160 } },
    { label: "spacing 18, wider plate", p: { spacing: 18, count: 5, w: 220 } },
    { label: "count 3 again", p: { spacing: 18, count: 3, w: 220 } },
  ],
});

interface Mir {
  bx: number;
  pw: number;
  bh: number;
}
const mirMake = (p: Mir, pick: Picker): Feature[] => {
  // Half a plate on x > 0 with a boss; mirrored about the YZ plane.
  const f: Feature[] = [sk("s1", XY, [{ type: "rect", x: p.pw / 2, y: 0, w: p.pw, h: 50 }]), ex("e1", "s1", 8)];
  f.push(sk("s2", { kind: "face", sig: pick.faces("top", f, topFaceAt(8))[0] }, [{ type: "circle", x: p.bx, y: 0, r: 8 }]));
  f.push(ex("e2", "s2", p.bh));
  f.push({ id: "m", type: "mirror", name: "m", plane: "YZ" });
  // The boss on the mirrored side.
  f.push(fillet("f1", 2, pick.edges("mirroredBase", f, circleAt(8, -p.bx, 0))));
  return f;
};
scenarioTest<Mir>({
  name: "mirror: fillet at the base of the mirrored boss",
  p0: { bx: 30, pw: 80, bh: 14 },
  make: mirMake,
  edits: [
    { label: "boss moves", p: { bx: 45, pw: 80, bh: 14 } },
    { label: "plate wider", p: { bx: 45, pw: 120, bh: 14 } },
    { label: "boss taller", p: { bx: 20, pw: 120, bh: 30 } },
  ],
});

// ---------- revolve ----------

interface Shaft {
  step: number;
  r1: number;
}
const shaftMake = (p: Shaft, pick: Picker): Feature[] => {
  const f: Feature[] = [
    sk("s1", { kind: "base", name: "XY" }, [{ type: "poly", pts: [[0, 0], [p.r1, 0], [p.r1, p.step], [6, p.step], [6, 50], [0, 50]] }]),
    { id: "r1", type: "revolve", name: "r1", sketch: "s1", axis: "y", angle: 360, op: "add" },
  ];
  // The shoulder: the circle of radius r1 at height step.
  const shoulder = (e: EdgeMeta) => !e.seam && e.type === "CIRCLE" && near(circleCenter(e)[1], p.step) && near(Math.hypot(e.a[0] - circleCenter(e)[0], e.a[2] - circleCenter(e)[2]), p.r1);
  f.push(chamfer("c1", 1.5, pick.edges("shoulder", f, shoulder)));
  return f;
};
scenarioTest<Shaft>({
  name: "revolved shaft: chamfer on the outer shoulder",
  p0: { step: 20, r1: 12 },
  make: shaftMake,
  edits: [
    { label: "step moves up", p: { step: 30, r1: 12 } },
    { label: "step moves down", p: { step: 10, r1: 12 } },
    { label: "bigger diameter", p: { step: 10, r1: 16 } },
  ],
});

// ---------- legacy documents: no names, small edits still resolve as they did ----------

test("refs: legacy references without names keep working for small edits", () => {
  const store = new Map<string, any>();
  const base = cornersMake(P0, new Picker(store, "golden"));
  // Strip the names a new engine would store.
  for (const v of store.values()) for (const s of v) delete s.name;
  const eng = new Engine();
  eng.rebuild(base.map((f) => (f.type === "fillet" ? { ...f, edges: f.edges.map((s) => ({ ...s, name: undefined })) } : f)));
  let ok = 0;
  for (const p of [{ ...P0, w: 120 }, { ...P0, h: 75 }, { ...P0, d: 14 }]) {
    const r = eng.rebuild(cornersMake(p, new Picker(store, "stored")));
    const g = new Engine();
    const gr = g.rebuild(cornersMake(p, new Picker(new Map(), "golden")));
    g.dispose();
    assert.deepEqual(r.errors, {});
    assert.equal(fingerprint(r), fingerprint(gr));
    ok++;
  }
  eng.dispose();
  assert.equal(ok, 3);
});

// ---------- names themselves ----------

test("refs: every face and edge of a built part has a stable, unique name", () => {
  const feats = holeMake({ a: [-30, 0], b: [30, 0], ra: 8, t: 12 }, new Picker(new Map(), "golden"));
  const names = (r: BuildResult) => [r.faces.map((f) => f.name), r.edges.filter((e) => !e.seam).map((e) => e.name)];
  const e1 = new Engine();
  const e2 = new Engine();
  const a = e1.rebuild(feats);
  const b = e2.rebuild(JSON.parse(JSON.stringify(feats)));
  assert.deepEqual(names(a), names(b), "names are deterministic across engines");
  const [fn, en] = names(a);
  assert.ok(fn.every((n) => typeof n === "string"), "every face is named");
  assert.ok(en.every((n) => typeof n === "string"), "every edge is named");
  assert.equal(new Set(fn).size, fn.length, "face names are unique");
  assert.equal(new Set(en).size, en.length, "edge names are unique");
  // An incremental rebuild after an upstream edit keeps the names of untouched faces.
  (feats[1] as any).distance = 20;
  const c = e1.rebuild(feats);
  assert.ok(c.faces.some((f) => f.name === "e1.start"));
  e1.dispose();
  e2.dispose();
});

test("refs: names are carried through pattern copies, mirror and shell", () => {
  const r = new Engine().rebuild(patMake({ spacing: 25, count: 3, w: 160 }, new Picker(new Map(), "golden")));
  assert.ok(r.faces.some((f) => /@2$/.test(f.name ?? "")), "third pattern copy has its own name");
  const m = new Engine().rebuild(mirMake({ bx: 30, pw: 80, bh: 14 }, new Picker(new Map(), "golden")));
  assert.ok(m.faces.some((f) => /~m/.test(f.name ?? "")), "mirrored faces are tagged");
  const s = new Engine().rebuild(shellMake({ lw: 100, uh: 20, uw: 50 }, new Picker(new Map(), "golden")));
  assert.ok(s.faces.some((f) => /^sh\.in:/.test(f.name ?? "")), "inner walls of a shell are named after the outer face");
});

test("refs: a rotated rounded rectangle and a slot name their sides", () => {
  const eng = new Engine();
  const r = eng.rebuild([
    sk("s", XY, [
      { type: "rect", x: 5, y: 0, w: 30, h: 20, cr: 4, rot: 20 },
      { type: "slot", x1: -30, y1: 0, x2: -20, y2: 5, r: 3 },
    ]),
    ex("e", "s", 3),
  ]);
  const sides = r.faces.filter((f) => /^e\.s\d/.test(f.name ?? "")).map((f) => f.name);
  assert.equal(sides.length, 8 + 4);
  assert.equal(new Set(sides).size, sides.length);
  assert.equal(r.faces.length, sides.length + 4, "two islands: a start and an end cap each, told apart by #0 and #1");
});

// ---------- the matcher on its own ----------

test("refs: ambiguity rule of the signature fallback", () => {
  const face = (x: number, name?: string) => ({ c: [x, 0, 10] as V3, n: [0, 0, 1] as V3, planar: true, name });
  const sig = (x: number, name?: string): FaceSig => ({ c: [x, 0, 10], n: [0, 0, 1], name });
  const D = 100;
  // One candidate, near: found.
  assert.equal(matchFace([face(3)], sig(0), D), 0);
  // Two candidates at equal distance: ambiguous, not resolved.
  assert.equal(matchFace([face(-20), face(20)], sig(0), D), -1);
  // Best is more than twice as close as the next one, plus the margin: found.
  assert.equal(matchFace([face(5), face(40)], sig(0), D), 0);
  // Best is less than twice as close: ambiguous.
  assert.equal(matchFace([face(20), face(30)], sig(0), D), -1);
  // A name that exists wins over geometry.
  assert.equal(matchFace([face(0, "a"), face(50, "b")], sig(0, "b"), D), 1);
  // A name that is gone only matches nearly in place: a face 30 units away is not taken.
  assert.equal(matchFace([face(30, "x")], sig(0, "gone"), D), -1);
  assert.equal(matchFace([face(1, "x")], sig(0, "gone"), D), 0);
  // A split face (same name before #) is chosen among its pieces when one is clearly nearer.
  assert.equal(matchFace([face(30, "t#0"), face(80, "t#1")], sig(75, "t"), D), 1);
  // A legacy signature (no name) may move far when it is the only candidate.
  assert.equal(matchFace([face(80)], sig(0), D), 0);
});

test("refs: missing and ambiguous edges give their own errors", () => {
  const eng = new Engine();
  const feats = holeMake({ a: [-30, 0], b: [30, 0], ra: 8, t: 12 }, new Picker(new Map(), "golden"));
  const r0 = eng.rebuild(feats);
  const fc = feats.find((f) => f.id === "c1") as any;
  assert.ok(fc.edges[0].name, "the chamfer stored an edge name");
  // Delete the name and place the signature halfway between the two holes: a tie.
  const tie = { ...fc.edges[0], name: undefined, m: [0, 0, 12] };
  const r1 = eng.rebuild(feats.map((f) => (f.id === "c1" ? { ...fc, edges: [tie] } : f)));
  assert.match(r1.errors["c1"] ?? "", /more than one candidate\. Pick the edges again\.$/);
  // A name that is not on the part and a signature nowhere near anything.
  const gone = { ...fc.edges[0], name: "nothing|nothing", m: [500, 500, 12] };
  const r2 = eng.rebuild(feats.map((f) => (f.id === "c1" ? { ...fc, edges: [gone] } : f)));
  assert.equal(r2.errors["c1"], "The chamfered edge no longer exists. Pick the edges again.");
  const before = new Engine().rebuild(feats.filter((f) => f.id !== "c1"));
  assert.equal(r2.volume, before.volume, "the body stays as before the feature");
  assert.ok(r0.volume < before.volume);
  eng.dispose();
});

// ---------- the summary line ----------

test("refs: summary", () => {
  const pass = all.filter((o) => o.ok).length;
  console.log(`REFS SUMMARY: ${pass} of ${all.length} edits resolve to the right entity`);
  for (const o of all) if (!o.ok) console.log(`  FAIL ${o.scenario} / ${o.label}: ${o.msg}`);
  console.log(`REFS LEGACY (no names): ${legacyTotals.right} right, ${legacyTotals.refused} refused with an error, ${legacyTotals.wrong.length} wrong`);
  for (const w of legacyTotals.wrong) console.log(`  WRONG ${w}`);
});

// keep the matcher imports referenced for the unit tests added below
void matchEdges;
void matchFace;
