// Writes public/default-part.mill: the part every launch opens. A small mounting plate made only of native
// features (profiles, extrudes, fillets, holes, a pattern, a chamfer) with named parameters, so every piece of the
// part can be edited. Run with: node scripts/default-part.ts
import fs from "node:fs";
import { initKernel } from "../test/setup.ts";
import { Engine } from "../src/engine.ts";
import type { BuildResult, EdgeMeta, FaceMeta } from "../src/engine.ts";
import { defaultHole } from "../src/holes.ts";
import { faceFrame, toLocal } from "../src/model.ts";
import type { EdgeSig, FaceSig, Feature, PartDocument, V3 } from "../src/model.ts";
import { applyParams } from "../src/params.ts";

await initKernel();
const eng = new Engine();
const doc: PartDocument = {
  format: "mill-part",
  version: 1,
  name: "Sample Plate",
  units: "mm",
  params: [
    { name: "length", expr: "60", note: "plate length along X" },
    { name: "width", expr: "40", note: "plate width along Y" },
    { name: "thick", expr: "8", note: "plate thickness" },
    { name: "boss_d", expr: "18", note: "boss diameter" },
    { name: "bore_d", expr: "10", note: "bore through the boss" },
  ],
  features: [],
};
const esig = (e: EdgeMeta): EdgeSig => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj, name: e.name });
const fsig = (f: FaceMeta): FaceSig => ({ c: f.c, n: f.n, name: f.name });
let r: BuildResult;
const add = (f: Feature): void => {
  doc.features.push(f);
  applyParams(doc);
  r = eng.rebuild(doc.features);
  if (r.errors[f.id]) throw new Error(`${f.name}: ${r.errors[f.id]}`);
};
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const flatAt = (z: number): FaceMeta => r.faces.filter((f) => f.planar && f.n[2] > 0.99 && near(f.c[2], z)).sort((a, b) => b.area - a.area)[0];

add({ id: "sk1", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40, exprs: { w: "length", h: "width" } }] });
add({ id: "ex1", type: "extrude", name: "Extrude 1", sketch: "sk1", distance: 8, op: "add", exprs: { distance: "thick" } } as Feature);
add({ id: "fl1", type: "fillet", name: "Fillet 1", radius: 5, edges: r!.edges.filter((e) => !e.seam && e.type === "LINE" && Math.abs(e.d[2]) > 0.9).map(esig) });

// A round boss in the middle with a bore through the whole part.
add({ id: "sk2", type: "sketch", name: "Profile 2", plane: { kind: "face", sig: fsig(flatAt(8)) }, profiles: [{ type: "circle", x: 0, y: 0, r: 9, exprs: { r: "boss_d / 2" } }] });
add({ id: "ex2", type: "extrude", name: "Extrude 2", sketch: "sk2", distance: 10, op: "add" });
add({ id: "sk3", type: "sketch", name: "Profile 3", plane: { kind: "face", sig: fsig(flatAt(18)) }, profiles: [{ type: "circle", x: 0, y: 0, r: 5, exprs: { r: "bore_d / 2" } }] });
add({ id: "ex3", type: "extrude", name: "Cut 1", sketch: "sk3", distance: 10, op: "cut", throughAll: true });

// Four counterbored M4 holes near the corners.
const top = flatAt(8);
const frame = faceFrame(fsig(top));
const corners: V3[] = [[23, 13, 8], [-23, 13, 8], [-23, -13, 8], [23, -13, 8]];
add({ id: "ho1", type: "hole", name: "Hole 1", face: fsig(top), positions: corners.map((p) => toLocal(frame, p)), ...defaultHole("counterbore", "iso", "M4", "normal"), throughAll: true } as Feature);

// A slot pocket beside the boss, repeated on the other side.
add({ id: "sk4", type: "sketch", name: "Profile 4", plane: { kind: "face", sig: fsig(flatAt(8)) }, profiles: [{ type: "slot", x1: 16.5, y1: -5, x2: 16.5, y2: 5, r: 2.5 }] });
add({ id: "ex4", type: "extrude", name: "Cut 2", sketch: "sk4", distance: 3, op: "cut" });
add({ id: "pt1", type: "pattern", name: "Pattern 1", source: "ex4", kind: "circular", axis: "z", count: 2, spacing: 360 });

// A round where the boss meets the plate, and a bevel on the top rim of the boss.
add({ id: "fl2", type: "fillet", name: "Fillet 2", radius: 2, edges: r!.edges.filter((e) => e.type === "CIRCLE" && near(e.m[2], 8) && near(e.len, 2 * Math.PI * 9)).map(esig) });
add({ id: "ch1", type: "chamfer", name: "Chamfer 1", distance: 1, edges: r!.edges.filter((e) => e.type === "CIRCLE" && near(e.m[2], 18) && near(e.len, 2 * Math.PI * 9)).map(esig) });

if (!r!.valid || Object.keys(r!.errors).length) throw new Error("The default part did not build cleanly");
fs.writeFileSync(new URL("../public/default-part.mill", import.meta.url), JSON.stringify(doc));
const size = r!.bbox!.max.map((v, i) => +(v - r!.bbox!.min[i]).toFixed(3));
console.log(`wrote public/default-part.mill: ${doc.features.length} features, ${size.join(" x ")} mm, volume ${r!.volume.toFixed(1)} mm3, ${r!.faces.length} faces`);
