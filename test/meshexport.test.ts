// Mesh export formats: OBJ, PLY, GLB and 3MF written from the mesh of a block.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { to3MF, toAssemblyGLB, toGLB, toOBJ, toPLY, weld, crc32 } from "../src/meshexport.ts";

before(async () => {
  await initKernel();
});

const block = () => {
  const r = new Engine().rebuild([
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 40, h: 20 }, { type: "circle", x: 0, y: 0, r: 4 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" },
  ]);
  return r.mesh!;
};

test("OBJ lists every vertex and triangle", () => {
  const m = block();
  const lines = toOBJ(m).split("\n");
  assert.equal(lines.filter((l) => l.startsWith("v ")).length, m.positions.length / 3);
  assert.equal(lines.filter((l) => l.startsWith("f ")).length, m.indices.length / 3);
});

test("PLY and GLB have the right sizes and headers", () => {
  const m = block();
  const ply = new Uint8Array(toPLY(m));
  assert.equal(new TextDecoder().decode(ply.slice(0, 3)), "ply");
  const glb = new DataView(toGLB(m));
  assert.equal(glb.getUint32(0, true), 0x46546c67);
  assert.equal(glb.getUint32(8, true), glb.byteLength);
  const jl = glb.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb.buffer, 20, jl)));
  assert.equal(json.accessors[2].count, m.indices.length);
  // 40 mm wide, in meters.
  assert.ok(Math.abs(json.accessors[0].max[0] - json.accessors[0].min[0] - 0.04) < 1e-6);
});

test("3MF is a zip that unzip accepts, and the welded mesh is closed", (t) => {
  const m = block();
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const { verts, tris } = weld(m);
  // Closed surface: every edge is used once in each direction.
  const edges = new Map<string, number>();
  for (let i = 0; i < tris.length; i += 3) for (let k = 0; k < 3; k++) { const key = `${tris[i + k]}>${tris[i + ((k + 1) % 3)]}`; edges.set(key, (edges.get(key) ?? 0) + 1); }
  for (const [k, n] of edges) { const [a, b] = k.split(">"); assert.equal(n, 1); assert.equal(edges.get(`${b}>${a}`), 1, `edge ${k} has no partner`); }
  // Volume from the welded mesh: 40 x 20 x 10 minus the hole.
  let vol = 0;
  for (let i = 0; i < tris.length; i += 3) {
    const p = (j: number) => [verts[3 * j], verts[3 * j + 1], verts[3 * j + 2]];
    const [a, b, c] = [p(tris[i]), p(tris[i + 1]), p(tris[i + 2])];
    vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  assert.ok(Math.abs(vol - (8000 - Math.PI * 16 * 10)) < 8, `volume ${vol}`);
  const file = join(mkdtempSync(join(tmpdir(), "mill-")), "block.3mf");
  writeFileSync(file, new Uint8Array(to3MF(m, "block")));
  // Some build machines have no unzip.
  if (spawnSync("unzip", ["-v"]).error) return t.diagnostic("no unzip on this machine: the zip is not tested");
  const out = execFileSync("unzip", ["-t", file]).toString();
  assert.match(out, /No errors detected/);
  assert.match(out, /3D\/3dmodel\.model/);
});

test("the GLB of an assembly: one node for each placed part, a shared mesh for a repeated part, colors and places", () => {
  const m = block();
  const glb = new DataView(
    toAssemblyGLB(
      [
        { name: "Plate:1", key: "p", mesh: m, pos: [0, 0, 0], quat: [0, 0, 0, 1], color: "#d3dae2" },
        { name: "Bar:1", key: "b", mesh: m, pos: [50, 0, 10], quat: [0, 0, Math.SQRT1_2, Math.SQRT1_2], color: "#8fb5ea" },
        { name: "Bar:2", key: "b", mesh: m, pos: [50, 40, 10], quat: [0, 0, 0, 1], color: "#8fb5ea" },
        { name: "Gone:1", key: "g", mesh: { positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0) }, pos: [0, 0, 0], quat: [0, 0, 0, 1] },
      ],
      "Rig",
    ),
  );
  assert.equal(glb.getUint32(0, true), 0x46546c67);
  assert.equal(glb.getUint32(8, true), glb.byteLength);
  const jl = glb.getUint32(12, true);
  assert.equal(jl % 4, 0);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(glb.buffer, 20, jl)));
  // A root that turns Z-up to Y-up, and three parts under the root (the part with no mesh is left out).
  assert.equal(json.nodes.length, 4);
  assert.deepEqual(json.nodes[0].children, [1, 2, 3]);
  assert.deepEqual(json.nodes.slice(1).map((n: any) => n.name), ["Plate:1", "Bar:1", "Bar:2"]);
  // The two bars share one mesh and one set of triangles; the file holds two meshes and two colors.
  assert.equal(json.nodes[2].mesh, json.nodes[3].mesh);
  assert.equal(json.meshes.length, 2);
  assert.equal(json.accessors.length, 6);
  assert.equal(json.materials.length, 2);
  assert.equal(json.meshes[1].name, "Bar");
  // Places are meters; the turn is carried as given.
  assert.deepEqual(json.nodes[2].translation, [0.05, 0, 0.01]);
  assert.deepEqual(json.nodes[3].translation, [0.05, 0.04, 0.01]);
  assert.ok(Math.abs(json.nodes[2].rotation[2] - Math.SQRT1_2) < 1e-12);
  // Colors are linear: the light gray #d3dae2 is about 0.65 in red, not 0.83.
  const gray = json.materials[0].pbrMetallicRoughness.baseColorFactor;
  assert.ok(Math.abs(gray[0] - 0.6514) < 2e-3 && gray[3] === 1, `gray ${gray}`);
  // Every view lies inside the binary part, on a multiple of four bytes.
  const binLen = glb.getUint32(20 + jl, true);
  assert.equal(json.buffers[0].byteLength, binLen);
  for (const v of json.bufferViews) assert.ok(v.byteOffset % 4 === 0 && v.byteOffset + v.byteLength <= binLen);
  assert.equal(json.accessors[2].count, m.indices.length);
});
