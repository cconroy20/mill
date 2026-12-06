// Randomized parts (fixed seed): each must build into a valid, watertight solid with the expected volume.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { checkMesh } from "../src/meshcheck.ts";
import type { Feature, Profile } from "../src/model.ts";

before(async () => {
  await initKernel();
});

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("random plates with holes, fillets, pockets and patterns", () => {
  const rand = rng(20261204);
  const between = (a: number, b: number) => a + (b - a) * rand();
  const eng = new Engine();
  let built = 0;
  for (let n = 0; n < 40; n++) {
    const w = between(30, 160);
    const h = between(20, 100);
    const d = between(2, 40);
    const profiles: Profile[] = [{ type: "rect", x: between(-10, 10), y: between(-10, 10), w, h }];
    const [cx, cy] = [profiles[0].type === "rect" ? profiles[0].x : 0, profiles[0].type === "rect" ? profiles[0].y : 0];
    // Holes on a coarse grid of cells so that they never overlap each other or the boundary.
    let holeArea = 0;
    const cells = 3;
    const fr = between(1.5, Math.min(w, h) / 8); // corner fillet radius, kept clear of the holes
    for (let i = 0; i < cells; i++) {
      for (let j = 0; j < 2; j++) {
        if (rand() < 0.45) continue;
        const cw = (w - 2 * fr - 4) / cells;
        const ch = (h - 2 * fr - 4) / 2;
        const r = between(0.8, Math.min(cw, ch) / 2 - 0.6);
        if (r <= 0.8) continue;
        const x = cx - (w - 2 * fr - 4) / 2 + cw * (i + 0.5);
        const y = cy - (h - 2 * fr - 4) / 2 + ch * (j + 0.5);
        if (rand() < 0.3) {
          const half = (cw / 2 - r) * 0.8;
          profiles.push({ type: "slot", x1: x - half, y1: y, x2: x + half, y2: y, r });
          holeArea += Math.PI * r * r + 2 * r * 2 * half;
        } else {
          profiles.push({ type: "circle", x, y, r });
          holeArea += Math.PI * r * r;
        }
      }
    }
    const feats: Feature[] = [
      { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: rand() < 0.5 ? "XY" : rand() < 0.5 ? "XZ" : "YZ" }, profiles },
      { id: "e", type: "extrude", name: "e", sketch: "s", distance: d, op: "add", symmetric: rand() < 0.3 || undefined, flip: rand() < 0.3 || undefined },
    ];
    let r = eng.rebuild(feats);
    const label = `case ${n} (${w.toFixed(1)}x${h.toFixed(1)}x${d.toFixed(1)}, ${profiles.length - 1} holes)`;
    assert.deepEqual(r.errors, {}, label);
    let expected = (w * h - holeArea) * d;
    assert.ok(Math.abs(r.volume - expected) < 1e-6 * expected, `${label} volume ${r.volume} vs ${expected}`);

    // Fillet the four corner edges of the plate (the long edges normal to the sketch plane at the corners).
    const frame = r.frames["s"];
    const corners = r.edges.filter((e) => {
      if (e.seam || e.type !== "LINE") return false;
      if (Math.abs(e.d[0] * frame.n[0] + e.d[1] * frame.n[1] + e.d[2] * frame.n[2]) < 0.99) return false;
      const rel = [e.m[0] - frame.o[0], e.m[1] - frame.o[1], e.m[2] - frame.o[2]];
      const u = rel[0] * frame.x[0] + rel[1] * frame.x[1] + rel[2] * frame.x[2];
      const v = rel[0] * frame.y[0] + rel[1] * frame.y[1] + rel[2] * frame.y[2];
      return Math.abs(Math.abs(u - cx) - w / 2) < 1e-6 && Math.abs(Math.abs(v - cy) - h / 2) < 1e-6;
    });
    assert.equal(corners.length, 4, `${label} corner edges`);
    feats.push({ id: "f", type: "fillet", name: "f", radius: fr, edges: corners.map((e) => ({ m: e.m, d: e.d, type: e.type, len: e.len, adj: e.adj })) });
    r = eng.rebuild(feats);
    assert.deepEqual(r.errors, {}, `${label} fillet`);
    expected -= (4 - Math.PI) * fr * fr * d;
    assert.ok(Math.abs(r.volume - expected) < 1e-6 * expected, `${label} filleted volume ${r.volume} vs ${expected}`);

    // Then change the plate dimensions: the fillets must follow.
    const grow = between(1.05, 1.6);
    (profiles[0] as any).w = w * grow;
    r = eng.rebuild(feats);
    assert.deepEqual(r.errors, {}, `${label} after widening`);
    expected = (w * grow * h - holeArea) * d - (4 - Math.PI) * fr * fr * d;
    assert.ok(Math.abs(r.volume - expected) < 1e-6 * expected, `${label} widened volume ${r.volume} vs ${expected}`);

    assert.ok(r.valid, `${label} validity`);
    const m = checkMesh(r.mesh!);
    assert.equal(m.openEdges, 0, `${label} watertight`);
    assert.equal(m.inconsistentEdges, 0, `${label} winding`);
    assert.equal(m.degenerateTriangles, 0, `${label} degenerate triangles`);
    assert.ok(Math.abs(m.volume - r.volume) < 6e-3 * r.volume, `${label} mesh volume ${m.volume} vs ${r.volume}`);
    built++;
  }
  eng.dispose();
  assert.equal(built, 40);
});

test("random bosses, pockets and shells on a block", () => {
  const rand = rng(777);
  const between = (a: number, b: number) => a + (b - a) * rand();
  const eng = new Engine();
  for (let n = 0; n < 25; n++) {
    const w = between(40, 120);
    const h = between(40, 120);
    const d = between(15, 60);
    const feats: Feature[] = [
      { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w, h }] },
      { id: "e", type: "extrude", name: "e", sketch: "s", distance: d, op: "add" },
    ];
    let r = eng.rebuild(feats);
    let expected = w * h * d;
    const label = `block ${n}`;
    // A boss or a pocket on each of up to three faces.
    const picks = r.faces.filter((f) => f.planar).sort(() => rand() - 0.5).slice(0, 1 + Math.floor(rand() * 3));
    picks.forEach((f, k) => {
      const size = Math.sqrt(f.area);
      const rr = between(2, size / 6);
      const depth = between(1, 8);
      const cut = rand() < 0.5;
      feats.push({ id: `s${k}`, type: "sketch", name: `s${k}`, plane: { kind: "face", sig: { c: f.c, n: f.n } }, profiles: [] });
      feats.push({ id: `e${k}`, type: "extrude", name: `e${k}`, sketch: `s${k}`, distance: depth, op: cut ? "cut" : "add" });
      // Place the circle at the face center, expressed in the face's sketch frame.
      const fr = eng.rebuild(feats.slice(0, -1)).frames[`s${k}`];
      const rel = [f.c[0] - fr.o[0], f.c[1] - fr.o[1], f.c[2] - fr.o[2]];
      const u = rel[0] * fr.x[0] + rel[1] * fr.x[1] + rel[2] * fr.x[2];
      const v = rel[0] * fr.y[0] + rel[1] * fr.y[1] + rel[2] * fr.y[2];
      (feats[feats.length - 2] as any).profiles = [{ type: "circle", x: u, y: v, r: rr }];
      expected += (cut ? -1 : 1) * Math.PI * rr * rr * depth;
    });
    r = eng.rebuild(feats);
    assert.deepEqual(r.errors, {}, label);
    assert.ok(Math.abs(r.volume - expected) < 1e-6 * expected, `${label} volume ${r.volume} vs ${expected}`);
    assert.ok(r.valid, `${label} validity`);
    const m = checkMesh(r.mesh!);
    assert.equal(m.openEdges, 0, `${label} watertight`);
    assert.ok(Math.abs(m.volume - r.volume) < 6e-3 * r.volume, `${label} mesh volume`);
  }
  eng.dispose();
});
