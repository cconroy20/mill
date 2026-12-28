// SolidWorks parts read as Mill features (src/sldprt/features.ts): NIST parts that rebuild the solid stored in the
// file, and one that stops at a mirror of features, which Mill does not read yet.
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initKernel, NATIVE } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { R } from "../src/kernel/index.ts";
import { importFeatures, kindOf, MATCH, profilesOf } from "../src/sldprt/features.ts";
import { frameOf } from "../src/model.ts";
import { suppressedAt } from "../src/sldprt/tree.ts";
import type { SwSketch } from "../src/sldprt/tree.ts";

// On the GitHub machines other than mac-arm64 (MILL_SW_NATIVE=0) the native kernel's runs of these parts are left out:
// there they passed the memory of the machine or the time of the step. The WebAssembly step runs them on every machine.
const leftOut = NATIVE && process.env.MILL_SW_NATIVE === "0";
const test = (name: string, fn: () => void | Promise<void>): void => {
  void nodeTest(name, leftOut ? { skip: "native SolidWorks parts run on mac-arm64 only" } : {}, fn);
};

const dir = new URL("./fixtures/sldprt/", import.meta.url);
const part = (name: string) => new Uint8Array(readFileSync(new URL(name, dir)));

test("ftc_11 opens as a profile and a revolve that rebuild the stored solid", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ftc_11_asme1_rb_sw1802.SLDPRT"));
  assert.ok(r.ok, JSON.stringify(r.failed));
  assert.equal(r.failed, undefined);
  assert.deepEqual(r.features.map((f) => f.type), ["sketch", "revolve"]);
  assert.ok(Math.abs(r.target - 5129.39) < 0.01, `target ${r.target}`);
  assert.ok(r.difference <= MATCH * r.target, `difference ${r.difference}`);
  // The features alone, built again as a document opens them, give the same volume.
  const eng = new Engine();
  await eng.prepare(r.features);
  const b = eng.rebuild(r.features, { mesh: false });
  assert.equal(Object.keys(b.errors).length, 0, JSON.stringify(b.errors));
  assert.ok(Math.abs(R.measureVolume(eng.body) - r.target) < MATCH * r.target);
  eng.dispose();
});

test("ctc_01 opens as 14 features: extrudes, cuts, holes and fillets", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ctc_01_asme1_rd_sw1802.SLDPRT"));
  assert.ok(r.ok, JSON.stringify(r.failed));
  assert.equal(r.features.length, 14);
  const kinds = new Set(r.features.map((f) => f.type));
  for (const k of ["sketch", "extrude", "hole", "fillet"]) assert.ok(kinds.has(k as any), `no ${k} in ${[...kinds]}`);
  assert.ok(r.difference <= MATCH * r.target, `difference ${r.difference} of ${r.target}`);
});

test("ftc_09 opens as features: a linear pattern of a cut becomes a Mill pattern", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ftc_09_asme1_rd_sw1802.SLDPRT"));
  assert.ok(r.ok, JSON.stringify(r.failed));
  const pattern = r.features.find((f) => f.name === "LPattern7");
  assert.ok(pattern && pattern.type === "pattern", "LPattern7 is a pattern");
  assert.equal(pattern.kind, "linear");
  assert.equal(pattern.count, 2);
  assert.equal(pattern.axis, "z");
  assert.ok(Math.abs(pattern.spacing - 19.05) < 1e-9, `spacing ${pattern.spacing}`);
  assert.equal(r.features.find((f) => f.id === pattern.source)?.name, "Cut-Extrude3");
  // Angled chamfers come over with their angles.
  assert.ok(r.features.some((f) => f.type === "chamfer" && f.angle !== undefined && Math.abs(f.angle - 30) < 1e-9));
  const eng = new Engine();
  await eng.prepare(r.features);
  const b = eng.rebuild(r.features, { mesh: false });
  assert.equal(Object.keys(b.errors).length, 0, JSON.stringify(b.errors));
  assert.ok(Math.abs(R.measureVolume(eng.body) - r.target) < MATCH * r.target);
  eng.dispose();
});

test("ftc_09: a circular pattern of one hole is read as the positions of the hole", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ftc_09_asme1_rd_sw1802.SLDPRT"));
  assert.ok(r.ok, JSON.stringify(r.failed));
  // CirPattern1 copies a Hole Wizard hole alone: the hole takes the three instances as positions, 45 degrees apart on
  // a circle of 27.94 mm about a point of the part, with no pattern feature.
  assert.ok(!r.features.some((f) => f.name === "CirPattern1"));
  const hole = r.features.find((f) => f.id === "sw224");
  assert.ok(hole && hole.type === "hole", "the hole of CirPattern1");
  assert.equal(hole.positions.length, 3);
  const [a, b, c] = hole.positions;
  const d = (p: number[], q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  assert.ok(Math.abs(d(a, b) - 2 * 27.94 * Math.sin(Math.PI / 8)) < 1e-3, `${d(a, b)}`);
  assert.ok(Math.abs(d(b, c) - d(a, b)) < 1e-3);
  assert.ok(Math.abs(d(a, c) - 2 * 27.94 * Math.sin(Math.PI / 4)) < 1e-3);
});

test("ftc_08 opens as features: a fillet along the faces of an earlier fillet finds its edges", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ftc_08_asme1_rc_sw1802.SLDPRT"));
  assert.ok(r.ok, JSON.stringify(r.failed));
  const f6 = r.features.find((f) => f.name === "Fillet6");
  assert.ok(f6 && f6.type === "fillet", "Fillet6 is a fillet");
  assert.equal(f6.edges.length, 16);
  // Fillet7 sits above Fillet6 in the tree but names faces of Fillet6 in 8 of its 24 edges: those are left out.
  const f7 = r.features.find((f) => f.name === "Fillet7");
  assert.ok(f7 && f7.type === "fillet");
  assert.equal(f7.edges.length, 16);
  assert.ok(r.difference <= MATCH * r.target, `difference ${r.difference} of ${r.target}`);
});

test("ctc_05 reads its draft, its mirror of a cut and its blends, and matches the stored solid", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ctc_05_asme1_rd_sw1802.SLDPRT"));
  assert.equal(r.failed, undefined);
  assert.equal(r.ok, true);
  assert.ok(r.difference <= MATCH * r.target, `difference ${r.difference} of ${r.target}`);
  // Mirror1 mirrors Cut-Extrude3 across the YZ plane (its tapped holes follow as more hole positions).
  const m = r.features.find((f) => f.name === "Mirror1");
  assert.ok(m && m.type === "mirror", "Mirror1 is a mirror");
  assert.equal(m.plane, "YZ");
  assert.equal(m.source, r.features.find((f) => f.name === "Cut-Extrude3")?.id);
  // Draft2 tilts one side face of Boss-Extrude4 by 12.5 degrees about the top of Boss-Extrude2.
  const d = r.features.find((f) => f.name === "Draft2");
  assert.ok(d && d.type === "draft", "Draft2 is a draft");
  assert.equal(d.faces.length, 1);
  assert.ok(Math.abs(d.angle - 12.5) < 1e-9, `angle ${d.angle}`);
  assert.equal(d.flip, undefined);
  assert.equal(d.neutral.kind, "face");
  assert.ok(r.features.some((f) => f.name === "Cut-Extrude3"), "the cut after the draft is read");
});

test("ctc_02 reads its Shell as a Mill shell: opened at the top, 40 mm thick, inward", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ctc_02_asme1_rc_sw1802.SLDPRT"));
  const sh = r.features.find((f) => f.name === "Shell1");
  assert.ok(sh && sh.type === "shell", "Shell1 is a shell");
  assert.ok(Math.abs(sh.thickness - 40) < 1e-9, `thickness ${sh.thickness}`);
  // One face opens the shell: the top of Boss-Extrude1, at z = 0, facing up.
  assert.equal(sh.faces.length, 1);
  assert.ok(Math.abs(sh.faces[0].c[2]) < 1e-6 && sh.faces[0].n[2] > 0.99, JSON.stringify(sh.faces[0]));
  // Boss-Extrude4 is the stored copy of Boss-Extrude3 across y = 390: a Mill mirror of that boss alone, so an edit of
  // Boss-Extrude3 follows into the copy. The 3 degree cones on both come from later Draft features, not from the bosses.
  // Boss-Extrude5 is a contour drawn on model edges (two B-spline curves among them): read from the stored end cap as
  // a profile with exact spline segments. Boss-Extrude6 is the stored copy of it across x = 0 (its end cap is
  // named with a leading 0 where the original's is named with a 1), a Mill mirror. Boss-Extrude7 (40 mm each way) reads although a later
  // Draft tilts its start cap. Drafts 2 and 3 tilt the start caps of its two regions about the end faces (a later Draft4
  // turns those end faces too, so the neutral face is told apart by the part as rebuilt). The import then reads Cut-Extrude1,
  // Draft4 (20 faces), the holes and counterbores (a counterbore whose floor a split line cut into pieces, a bore with the
  // start face above its reference point), Cut-Extrude2 to 4 and Drafts 5 and 6. Draft7 tilts every wall of
  // Boss-Extrude5 (two extruded splines, which the kernel cannot draft): the import tapers that extrude instead (Taper
  // of Extrude), and Draft8, the same draft of its mirror, follows. Cut-Extrude8 and the features after it are read. The
  // rebuilt part matches the stored solid by volume, integrated to a millionth, and by points on the faces of each.
  assert.equal(r.failed, undefined, JSON.stringify(r.failed));
  assert.ok(r.ok);
  const tapered5 = r.features.find((f) => f.name === "Boss-Extrude5");
  assert.ok(tapered5?.type === "extrude" && Math.abs(Math.abs(tapered5.taper ?? 0) - 3) < 1e-9, "Boss-Extrude5 is tapered by 3 degrees");
  for (const name of ["Draft2", "Draft3", "Draft4", "Draft5", "Draft6", "Cut-Extrude4", "Diameter Hole7"]) assert.ok(r.features.some((f) => f.name.endsWith(name)), `${name} is read`);
  const d2 = r.features.find((f) => f.name === "Draft2");
  assert.ok(d2?.type === "draft" && Math.abs(d2.angle - 5) < 1e-9 && d2.faces.length === 1, "Draft2 tilts one cap by 5 degrees");
  assert.ok(r.features.some((f) => f.name === "Boss-Extrude7"), "Boss-Extrude7 is read");
  const e6 = r.features.find((f) => f.name === "Boss-Extrude6");
  assert.ok(e6?.type === "mirror" && e6.plane === "YZ", "Boss-Extrude6 mirrors Boss-Extrude5 across YZ");
  const e5 = r.features.find((f) => f.name === "Boss-Extrude5");
  assert.ok(e5?.type === "extrude" && Math.abs(e5.distance - 35) < 1e-9, "Boss-Extrude5 is a 35 mm extrude");
  const cont = r.features.find((f) => f.type === "sketch" && f.id === e5.sketch);
  assert.ok(cont?.type === "sketch" && cont.profiles.some((p) => p.type === "path" && p.segs.some((g) => g.spline)), "the contour has spline segments");
  const e3 = r.features.find((f) => f.name === "Boss-Extrude3");
  const e4 = r.features.find((f) => f.name === "Boss-Extrude4");
  assert.ok(e3?.type === "extrude" && e4?.type === "mirror");
  assert.equal(e4.source, e3.id);
  const pl = r.features.find((f) => f.id === e4.datum);
  assert.ok(pl?.type === "plane" && pl.from.kind === "base" && Math.abs(Math.abs(pl.from.offset ?? 0) - 390) < 1e-9, JSON.stringify(pl));
  // The shell follows the draft, as in the file.
  const order = r.features.map((f) => f.type);
  assert.ok(order.indexOf("draft") < order.indexOf("shell"));
  // Hollowed inward: the shell takes material from the drafted block, and the stored solid agrees as far as it goes.
  const eng = new Engine();
  await eng.prepare(r.features);
  const at = (name: string) => r.features.findIndex((f) => f.name === name) + 1;
  eng.rebuild(r.features.slice(0, at("Draft1")), { mesh: false });
  const solid = R.measureVolume(eng.body);
  eng.rebuild(r.features.slice(0, at("Shell1")), { mesh: false });
  const hollow = R.measureVolume(eng.body);
  assert.ok(hollow < 0.5 * solid && hollow > 0.1 * solid, `${hollow} of ${solid}`);
  eng.dispose();
});

test("ctc_03 reads its Move Face as push/pulls of the two pocket floors and rebuilds the stored solid", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ctc_03_asme1_rc_sw1802.SLDPRT"));
  assert.ok(r.ok, JSON.stringify(r.failed));
  const mv = r.features.filter((f) => f.name === "Move Face2");
  assert.equal(mv.length, 2);
  for (const m of mv) {
    assert.ok(m.type === "pushpull");
    // 0.2 inch outward; the sloped walls stay in their planes and carry on to the new floor (no wall square to it).
    assert.ok(Math.abs(m.distance - 5.08) < 1e-9, `distance ${m.distance}`);
    assert.equal(m.alone, true);
    assert.equal(m.extend, true);
  }
});

test("ftc_07 reads a drafted boss as an extrude and a draft of its sides", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ftc_07_asme1_rd_sw1802.SLDPRT"));
  // The file is read through the thin-wall cuts (the third is sketched on a slanted wall of the first, the fourth is the
  // mirror image of the third), through Cut-Extrude1 (up to an offset of 5.08 mm from the bottom face: its depth is the
  // 128.27 mm to the floor, not the offset) and the drafted Boss-Extrude3. Cut-Extrude3 is two lines at a corner of the
  // part (the other two sides of its profile lie out in the air) cut through all; Mirror2 and Mirror4 copy it about
  // the Right and Front Planes (Front Plane stores no frame); Mirror4 also copies the copy of Mirror2 (a mirror of a mirror,
  // named 300:(298:...) in the stored solid), so the corner notch has four images. The tapers of the three drafted
  // extrudes lean the way the planes of their stored faces do. Draft5 finds the neutral face (the floor of
  // Cut-Extrude1) and its eight corner walls. Cut-Extrude3 is an open profile of two lines at a corner: the outward
  // normals of its stored walls put the cut on the far side of the corner, an L-shaped outline of six sides around it,
  // and the walls lie above the profile plane, so the cut runs that way (through the boss, as in the stored solid). With
  // the walls where the stored solid has them, Draft5 drafts. The Clearance Holes after it drill from the datum planes
  // they are placed on; the four #17 holes stop where they first come out of the part, as the stored solid shows. The
  // file is read through the counterbores and the Body-Move/Copy. Fillet1 rounds the vertical corners of the block and,
  // above them, the corners of the flared flange: SolidWorks rounds each pair as if one after the other (the two rounds
  // meet, and each runs into the walls of the other edge), so Mill rounds them in steps, the edges between older faces
  // first, and the edges Fillet2 names are there. Fillet3 lists two edges on one edge of the part (rounded once). Both
  // kernels read every feature. On this part the booleans with the stored solid give volumes that cannot be right, so
  // the later choices are made by distances to the stored faces. The rebuilt part differs from the stored solid by
  // 0.055% of the volume, at corners of Fillet2: SolidWorks and OpenCASCADE blend those corners differently, with
  // faces up to 0.5 mm apart.
  assert.equal(r.failed?.name, "", JSON.stringify(r.failed));
  assert.match(r.failed?.reason ?? "", /differs from the stored solid by 0\.05\d% of the volume/);
  assert.ok(r.difference / r.target < 1e-3, `difference ${r.difference / r.target}`);
  assert.ok(r.features.some((g) => g.name === "VarFillet3"), "VarFillet3 is read");
  assert.ok(r.notes.some((n) => /^Fillet1: rounded in 3 steps, the edges between older faces first/.test(n)), r.notes.join("; "));
  for (const name of ["Fillet2", "VarFillet1", "Fillet3", "Fillet4"]) assert.ok(r.features.some((g) => g.name === name), `${name} is read`);
  assert.ok(r.notes.includes("CBORE for 1/4 Binding Head Machine Screw1: 4 counterbore holes, through all"), r.notes.join("; "));
  assert.ok(r.notes.includes("9/16 Clearance Hole1: 2 simple holes, through all"), r.notes.join("; "));
  assert.ok(r.notes.includes("#17 (0.173) Diameter Hole1: 4 simple holes, up to next"), r.notes.join("; "));
  assert.ok(r.features.some((g) => g.name === "Draft5" && g.type === "draft"), "Draft5 drafts the corner walls");
  const m4 = r.features.find((g) => g.name === "Mirror4") as any;
  assert.ok(m4 && m4.type === "mirror" && m4.bodies.includes("sw298:sw252"), "Mirror4 copies the copy that Mirror2 made");
  const c3 = r.features.find((g) => g.name === "Cut-Extrude3");
  assert.ok(c3 && c3.type === "extrude" && c3.throughAll, "Cut-Extrude3 cuts through all");
  const sk3 = r.features.find((g) => g.id === (c3 as any).sketch) as any;
  assert.equal(sk3.profiles[0].segs.length, 6, "the two lines are closed around the corner");
  assert.ok(r.features.some((g) => g.name === "Mirror4" && g.type === "mirror" && g.plane === "XY"), "Mirror4 about the Front Plane");
  const c1 = r.features.find((g) => g.name === "Cut-Extrude1");
  assert.ok(c1 && c1.type === "extrude" && Math.abs(c1.distance - 128.27) < 1e-6, `cut depth ${c1 && (c1 as any).distance}`);
  assert.ok(r.features.some((g) => g.name === "Boss-Extrude3 draft"), "the draft of the third boss");
  // The stored solid is moved 120.65 mm by a Body-Move/Copy later in the tree: the boss up to the first one is 12.7 mm.
  const b2 = r.features.find((g) => g.name === "Boss-Extrude2");
  assert.ok(b2 && b2.type === "extrude" && Math.abs(b2.distance - 12.7) < 1e-9, `boss depth ${b2 && (b2 as any).distance}`);
  assert.ok(r.features.some((g) => g.name === "Cut-Extrude-Thin3"), "the cut on the slanted wall is read");
  assert.ok(r.features.some((g) => g.name === "Cut-Extrude-Thin4" && g.type === "mirror"), "the fourth thin cut is a mirror");
  const e = r.features.find((g) => g.name === "Boss-Extrude1");
  assert.ok(e && e.type === "extrude");
  const d = r.features.find((g) => g.name === "Boss-Extrude1 draft");
  assert.ok(d && d.type === "draft", "the draft of the extrude");
  assert.equal(d.faces.length, 4);
  assert.ok(Math.abs(d.angle - 1) < 1e-9, `angle ${d.angle}`);
  assert.deepEqual(d.neutral, (r.features.find((g) => g.id === e.sketch) as any).plane);
  assert.ok(r.features.some((g) => g.name === "Boss-Extrude2"), "the second boss is read");
  // Cut-Extrude-Thin1: two lines, each thickened by 7.62 mm (D5) into a closed band, cut through all: the feature
  // stores no depth of its own (no D1).
  const c = r.features.find((g) => g.name === "Cut-Extrude-Thin1");
  assert.ok(c && c.type === "extrude" && c.op === "cut");
  assert.ok(c.throughAll, "through all");
  // The stored faces of the cut lie on its lines, so the lines are walls of the band, not its middle; their normals
  // settle the side without a trial.
  assert.ok(r.notes.some((n) => /^Cut-Extrude-Thin1: thickened to the left/.test(n)), r.notes.join("; "));
  const sk = r.features.find((g) => g.id === c.sketch);
  assert.ok(sk && sk.type === "sketch");
  assert.equal(sk.profiles.length, 2);
  for (const pr of sk.profiles) {
    assert.equal(pr.type, "path");
    if (pr.type !== "path") continue;
    assert.equal(pr.segs.length, 4);
    // The short edges of the band are as long as the thickness.
    const at = (i: number) => pr.pts.find((q) => q.id === i)!;
    const len = (sg: { a: number; b: number }) => Math.hypot(at(sg.a).x - at(sg.b).x, at(sg.a).y - at(sg.b).y);
    const lens = pr.segs.map(len).sort((u, v) => u - v);
    assert.ok(Math.abs(lens[0] - 7.62) < 1e-9 && Math.abs(lens[1] - 7.62) < 1e-9, `edges ${lens}`);
  }
});

test("ftc_06 reads a rib as an add up to next, and a boss up to a face", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ftc_06_asme1_rd_sw1802.SLDPRT"));
  // The older OpenCASCADE in the WASM kernel cannot fillet the sphere-cylinder edges of Boss-Extrude5, so the import
  // stops at Fillet2 there. The checks below run on the native kernel.
  if (!NATIVE) {
    assert.equal(r.failed?.name, "Fillet2", JSON.stringify(r.failed));
    return;
  }
  // Every feature reads, Fillet2 included (its edges meet a cylinder seam, which the import moves off the edge; the
  // record lists 15 edges and the stored solid rounds 7 more, along the rib, which the import adds), and the rebuilt
  // part matches the stored solid.
  assert.ok(r.features.some((g) => g.name === "Fillet2"), "Fillet2 reads");
  assert.ok(r.ok, JSON.stringify(r.failed));
  assert.ok(r.difference <= MATCH * r.target, `difference ${r.difference} of ${r.target}`);
  // The rib grows from the back of its profile to the part: an add up to next.
  const rib = r.features.find((g) => g.name === "Rib1");
  assert.ok(rib && rib.type === "extrude" && rib.op === "add" && rib.upToNext, JSON.stringify(rib));
  // Boss-Extrude4 ends on the top face of the part (y = 31.75 mm).
  const b = r.features.find((g) => g.name === "Boss-Extrude4");
  assert.ok(b && b.type === "extrude" && b.upToFace && b.upTo, JSON.stringify(b));
  assert.ok(Math.abs(b.upTo!.c[1] - 31.75) < 1e-6 && Math.abs(Math.abs(b.upTo!.n[1]) - 1) < 1e-9, JSON.stringify(b.upTo));
  // Revolve1 turns about a line 158.75 mm from the origin of its profile plane; Revolve2 (a ball, 107.95 mm).
  const r1 = r.features.find((g) => g.name === "Revolve1");
  assert.ok(r1 && r1.type === "revolve" && Math.abs(Math.abs(r1.offset ?? 0) - 158.75) < 1e-6, `offset ${r1 && (r1 as any).offset}`);
  const r2 = r.features.find((g) => g.name === "Revolve2");
  assert.ok(r2 && r2.type === "revolve" && Math.abs(Math.abs(r2.offset ?? 0) - 107.95) < 1e-6);
});

test("a file with no feature tree gives a reason, never a crash", async () => {
  await initKernel();
  const r = await importFeatures(new TextEncoder().encode("ISO-10303-21;\nHEADER;\nENDSEC;\n"));
  assert.equal(r.ok, false);
  assert.ok(r.failed?.reason);
  assert.equal(r.features.length, 0);
});

// A square as SolidWorks can store one: two point records at one corner, a line drawn twice, and a circle marked as
// stale whose point indices are out of date. The outline is the square alone.
test("a profile reads past split corners, doubled lines and stale entities", () => {
  const sk: SwSketch = {
    name: "Sketch1",
    id: 1,
    points: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
    segments: [
      { kind: "line", id: 1, a: 0, b: 1, construction: false },
      { kind: "line", id: 2, a: 1, b: 2, construction: false },
      { kind: "line", id: 3, a: 2, b: 3, construction: false },
      { kind: "line", id: 4, a: 3, b: 4, construction: false },
      { kind: "line", id: 5, a: 2, b: 1, construction: false },
      { kind: "arc", id: 6, a: 7, b: 7, c: 6, ccw: true, construction: false, stale: true },
    ],
    on: null,
  };
  const frame = { x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1], o: [0, 0, 0] } as any;
  const { profiles, sides } = profilesOf(sk, frame, frameOf({ kind: "base", name: "XY" }), new Set([1, 2, 3, 4]));
  assert.equal(profiles.length, 1);
  const p = profiles[0] as any;
  assert.equal(p.type, "path");
  assert.equal(p.segs.length, 4);
  assert.equal(p.pts.length, 4);
  assert.deepEqual([...sides.keys()].sort(), [1, 2, 3, 4]);
});

// The tip of a turned part drawn for a revolve: a line square to the axis runs past the axis to the other side, and the
// outline (the line from its top to the tip, the axis back from the tip) closes on the middle of that line. The outline
// is the triangle; the part of the line beyond the axis bounds nothing.
test("a profile that closes on the middle of a line ends there", () => {
  const sk: SwSketch = {
    name: "Sketch7",
    id: 1,
    points: [[145, 1.25], [145, -1.25], [147.1651, 0], [145, 0]],
    segments: [
      { kind: "line", id: 20, a: 0, b: 1, construction: false },
      { kind: "line", id: 21, a: 0, b: 2, construction: false },
      { kind: "line", id: 19, a: 2, b: 3, construction: false },
    ],
    on: null,
  };
  const frame = { x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1], o: [0, 0, 0] } as any;
  const { profiles, sides } = profilesOf(sk, frame, frameOf({ kind: "base", name: "XY" }), new Set([19, 20, 21]));
  assert.equal(profiles.length, 1);
  const p = profiles[0] as any;
  assert.equal(p.segs.length, 3);
  const at = (id: number) => p.pts.find((q: any) => q.id === id);
  // Each corner of the triangle, and no point below the axis.
  assert.ok(p.pts.every((q: any) => q.y >= -1e-12));
  assert.deepEqual(p.segs.map((g: any) => g.id).sort(), [19, 20, 21]);
  const side = p.segs.find((g: any) => g.id === 20);
  assert.deepEqual([at(side.a), at(side.b)].map((q: any) => [q.x, q.y]).sort((u: number[], v: number[]) => u[1] - v[1]), [[145, 0], [145, 1.25]]);
  assert.deepEqual([...sides.keys()].sort(), [19, 20, 21]);
});

// A notch drawn in from the edge of the part: the open chain is closed by the straight line between the ends of what
// is left once the pieces that run along the edge are dropped.
test("a profile of an open notch is closed along the edge of the part", () => {
  const sk: SwSketch = {
    name: "Sketch1",
    id: 1,
    points: [[10, 5], [10, 1], [0, 1], [0, -1], [10, -1], [10, -5]],
    segments: [
      { kind: "line", id: 1, a: 0, b: 1, construction: false },
      { kind: "line", id: 2, a: 1, b: 2, construction: false },
      { kind: "line", id: 3, a: 2, b: 3, construction: false },
      { kind: "line", id: 4, a: 3, b: 4, construction: false },
      { kind: "line", id: 5, a: 4, b: 5, construction: false },
    ],
    on: null,
  };
  const frame = { x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1], o: [0, 0, 0] } as any;
  const { profiles } = profilesOf(sk, frame, frameOf({ kind: "base", name: "XY" }), new Set([2, 3, 4]));
  assert.equal(profiles.length, 1);
  const p = profiles[0] as any;
  assert.equal(p.type, "path");
  assert.equal(p.segs.length, 4);
  assert.deepEqual(p.pts.map((q: any) => [q.x, q.y]).sort(), [[0, -1], [0, 1], [10, -1], [10, 1]]);
});

// Two notches drawn from the edge: the line along the edge runs on past each notch, and a construction line is the
// wall that closes it. The notches are the loops of the drawn and construction lines; the stubs along the edge are not.
test("construction walls close notches whose edge lines run on past them", () => {
  const sk: SwSketch = {
    name: "Sketch7",
    id: 1,
    points: [[-10, 0], [-6, 0], [-1, 0], [-1, 4], [-6, 4], [1, 0], [6, 0], [10, 0], [6, 4], [1, 4]],
    segments: [
      { kind: "line", id: 1, a: 0, b: 1, construction: false },
      { kind: "line", id: 2, a: 1, b: 2, construction: false },
      { kind: "line", id: 3, a: 2, b: 3, construction: false },
      { kind: "line", id: 4, a: 3, b: 4, construction: false },
      { kind: "line", id: 5, a: 1, b: 4, construction: true },
      { kind: "line", id: 6, a: 5, b: 6, construction: false },
      { kind: "line", id: 7, a: 6, b: 7, construction: false },
      { kind: "line", id: 8, a: 5, b: 9, construction: false },
      { kind: "line", id: 9, a: 9, b: 8, construction: false },
      { kind: "line", id: 10, a: 6, b: 8, construction: true },
    ],
    on: null,
  };
  const frame = { x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1], o: [0, 0, 0] } as any;
  const { profiles } = profilesOf(sk, frame, frameOf({ kind: "base", name: "XY" }), new Set([2, 3, 4, 6, 8, 9]));
  assert.equal(profiles.length, 1);
  const p = profiles[0] as any;
  // Two rectangles of four sides, with no side along the stubs (ids 1 and 7) and no diagonal bridge.
  assert.equal(p.segs.length, 8);
  assert.ok(!p.segs.some((g: any) => g.id === 1 || g.id === 7));
  const at = (id: number) => p.pts.find((q: any) => q.id === id);
  for (const g of p.segs) assert.ok([at(g.a).x - at(g.b).x, at(g.a).y - at(g.b).y].some((d) => Math.abs(d) < 1e-9), `side ${g.id} is not axis-aligned`);
});

// Lines that swept no face of the stored solid, in a feature whose circles did, cut nothing: no bridge closes them.
test("open lines that swept no face are not bridged when the feature swept faces elsewhere", () => {
  // Four L-shaped chains of two lines, and a circle at the end of each; the gap of a chain is short beside the whole.
  const points: [number, number][] = [];
  const segments: SwSketch["segments"] = [];
  for (let k = 0; k < 4; k++) {
    const x = 30 * k, i = points.length;
    points.push([x, 0], [x, -3], [x - 8, -3], [x - 8, -3]);
    segments.push({ kind: "line", id: 3 * k + 1, a: i, b: i + 1, construction: false }, { kind: "line", id: 3 * k + 2, a: i + 1, b: i + 2, construction: false }, { kind: "arc", id: 3 * k + 3, a: i + 3, b: i + 3, c: i + 2, ccw: true, construction: false });
  }
  const sk: SwSketch = { name: "Sketch15", id: 1, points, segments, on: null };
  const frame = { x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1], o: [0, 0, 0] } as any;
  const bridged = profilesOf(sk, frame, frameOf({ kind: "base", name: "XY" }), new Set());
  assert.ok(bridged.profiles.some((q) => q.type === "path"));
  const { profiles } = profilesOf(sk, frame, frameOf({ kind: "base", name: "XY" }), new Set([3, 6, 9, 12]));
  assert.deepEqual(profiles.map((q) => q.type), ["circle", "circle", "circle", "circle"]);
});

test("the suppressed flag is read after the objects that a feature holds", () => {
  // A node record: tag byte, 80 FF FE FF, name length and name, eight bytes, the node id and time, then a string,
  // six zero bytes, the count of objects held and the objects, a u32 and the flag.
  const record = (o: { name?: string; text?: string; objects?: number[]; flag?: number; long?: boolean }) => {
    const name = o.name ?? "Boss-Extrude1";
    const text = o.text ?? "";
    const out: number[] = [0x21, 0x80, 0xff, 0xfe, 0xff, name.length];
    for (const ch of name) out.push(ch.charCodeAt(0), 0);
    out.push(0, 0, 0, 0, 0x40, 1, 0, 0xc0, 7, 0, 0, 0, 0, 0, 0, 0);
    out.push(0xff, 0xfe, 0xff, o.long ? 0xff : text.length);
    for (const ch of text) out.push(ch.charCodeAt(0), 0);
    out.push(0, 0, 0, 0, 0, 0);
    const objects = o.objects ?? [0x1a2];
    out.push(objects.length & 0xff, objects.length >> 8);
    for (const t of objects) out.push(t & 0xff, t >> 8);
    out.push(0, 0, 0, 0, o.flag ?? 0, 0, 0, 0, ...new Array(16).fill(0));
    return new Uint8Array(out);
  };
  assert.equal(suppressedAt(record({ flag: 1 }), 0), true);
  assert.equal(suppressedAt(record({ flag: 0 }), 0), false);
  assert.equal(suppressedAt(record({ flag: 1, objects: [] }), 0), true);
  assert.equal(suppressedAt(record({ flag: 1, objects: [0x12, 0x34] }), 0), true);
  assert.equal(suppressedAt(record({ flag: 1, text: "note" }), 0), true);
  // An object written in full (a class tag with the high bit set) hides where the flag is.
  assert.equal(suppressedAt(record({ flag: 1, objects: [0x8004] }), 0), false);
  assert.equal(suppressedAt(record({ flag: 1, long: true }), 0), false);
});

test("ftc_10 reads a Body-Move/Copy as a Mill move of the part", async () => {
  await initKernel();
  const r = await importFeatures(part("nist_ftc_10_asme1_rb_sw1802.SLDPRT"));
  // The file reads through every feature and matches the stored solid: the clearance holes stop where they first come
  // out of the part (Up To Next), and the two counterbore edges that SolidWorks listed but did not round are left out.
  assert.ok(r.ok, JSON.stringify(r.failed));
  assert.ok(r.notes.some((n) => /Clearance Hole1: 3 simple holes, up to next/.test(n)), "the #5 holes stop at the first exit");
  // The counterbore cut into the bore of Screw1 (Screw2) reads, its bore taken from the neighboring hole.
  assert.ok(r.features.some((g) => g.name === "CBORE for #00 Binding Head Machine Screw2"), "Screw2 reads");
  assert.ok(r.features.some((g) => g.name === "Fillet2"), "Fillet2 reads");
  // Boss-Extrude5 has no sketch of its own and is no mirror of Boss-Extrude4 (its faces are shifted, and its side faces
  // have no twins): it extrudes the rectangle of Sketch4 that Boss-Extrude4 leaves, 4 mm from the same plane.
  const b5 = r.features.find((g) => g.name === "Boss-Extrude5");
  assert.ok(b5 && b5.type === "extrude" && b5.op === "add" && Math.abs(b5.distance - 4) < 1e-6, JSON.stringify(b5));
  const p5 = r.features.find((g) => g.id === (b5 as { sketch: string }).sketch) as { profiles: { segs: { id: number }[] }[] };
  assert.deepEqual(p5.profiles.flatMap((q) => q.segs.map((g) => g.id)).sort(), [6, 7, 8, 9]);
  assert.ok(!r.features.some((g) => g.type === "mirror" && g.name === "Boss-Extrude5"), "not a mirror");
  const m = r.features.find((g) => g.name === "Body-Move/Copy1");
  assert.ok(m && m.type === "move", "the move");
  assert.ok(Math.abs(m.dx - 62.5) < 1e-9 && Math.abs(m.dy) < 1e-9 && Math.abs(m.dz) < 1e-9, `shift ${m.dx} ${m.dy} ${m.dz}`);
  assert.equal(m.angle, 0);
  assert.ok(!m.copy, "the body moves and is not copied");
  // The base body, 140 mm long, now lies between x = -70 and 70 as in the stored solid.
  const eng = new Engine();
  const list = r.features.slice(0, r.features.indexOf(m) + 1);
  await eng.prepare(list);
  const b = eng.rebuild(list, { mesh: false });
  assert.equal(Object.keys(b.errors).length, 0, JSON.stringify(b.errors));
  const [lo, hi] = eng.body.boundingBox.bounds as [number[], number[]];
  assert.ok(Math.abs(lo[0] + 70) < 1e-6 && Math.abs(hi[0] - 70) < 1e-6, `x from ${lo[0]} to ${hi[0]}`);
  eng.dispose();
});

test("an imported body is recognized by the base body record, whatever the name", () => {
  const rec = (id: number, cls: string, name: string) => ({ record: { id, cls, name }, sketches: [], params: {} }) as any;
  const kind = (names: string[]) => {
    const features = names.map((n, k) => rec(k + 1, "moBaseBody_c", n));
    const tree = { features, planes: new Set<number>() } as any;
    return features.map((f) => kindOf(f, new Set(), tree, new Set(), new Set()));
  };
  assert.deepEqual(kind(["Imported1", "Imported-1-solid1", "Importiert1", "IMPORTED_2-1-solid1"]), ["imported", "imported", "imported", "imported"]);
  assert.notEqual(kind(["Base1"])[0], "imported");
  // The unnamed-class record that follows a base body is also part of the import.
  const base = rec(1, "moBaseBody_c", "Imported1");
  const next = rec(2, "#1234", "Imported2");
  const tree = { features: [base, next], planes: new Set<number>() } as any;
  assert.equal(kindOf(next, new Set(), tree, new Set(), new Set()), "imported");
});

test("a dowel pin made of one imported body opens as one import feature of the stored geometry", async () => {
  await initKernel();
  const r = await importFeatures(part("cps2018_pin_dowel_1mm.sldprt"));
  assert.ok(r.ok, JSON.stringify(r.failed));
  assert.deepEqual(r.features.map((f) => [f.type, f.name]), [["import", "Imported1"]]);
  assert.ok(Math.abs(r.target - 22.619) < 0.001, `target ${r.target}`);
  const eng = new Engine();
  await eng.prepare(r.features);
  const b = eng.rebuild(r.features, { mesh: false });
  assert.equal(Object.keys(b.errors).length, 0, JSON.stringify(b.errors));
  assert.ok(Math.abs(R.measureVolume(eng.body) - r.target) < 1e-6 * r.target);
  eng.dispose();
});

test("the end condition of a cut says whether it takes the material outside the profile", async () => {
  const { readEndSpecs } = await import("../src/sldprt/tree.ts");
  const u32 = (v: number) => [v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255];
  // The moEndSpec_c class name, then the data: 00 00, one flag, the outside flag, the reverse flag, a zero word, the
  // end condition, and the tag of the next object. The data of the second cut are read by the tag the cuts share.
  const data = (outside: number, reverse: number, end: number) => [0, 0, ...u32(1), ...u32(outside), ...u32(reverse), 0, 0, ...u32(end), ...u32(0), 0x80, 0x80];
  const def = [...Buffer.from("\xff\xff\x01\x00\x0b\x00moEndSpec_c", "latin1")];
  const b = new Uint8Array([...def, ...data(1, 0, 0), ...data(0, 1, 1)]);
  const s = Buffer.from(b).toString("latin1");
  const at = def.length + 26;
  const first = { record: { cls: "moCut_c", name: "Cut-Extrude1" }, span: [0, at], params: {}, sketches: [], refs: [] } as any;
  const second = { record: { cls: "moCut_c", name: "Cut-Extrude2" }, span: [at - 2, b.length], params: {}, sketches: [], refs: [] } as any;
  readEndSpecs(b, s, [first, second]);
  assert.deepEqual(first.end, { type: 0, reverse: false, outside: true });
  assert.deepEqual(second.end, { type: 1, reverse: true }, "an ordinary cut does not take the outside");
});
