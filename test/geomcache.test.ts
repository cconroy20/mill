// The geometry cache of the desktop app (native kernel only): a STEP file read from disk is split into solids
// that are stored in the cache, a document names the solids there, and builds of parts are kept for display.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initKernel, NATIVE } from "./setup.ts";
import { Engine, setRefLoader } from "../src/engine.ts";
import { legacyKey, MISSING_GEOMETRY } from "../src/model.ts";
import type { Feature } from "../src/model.ts";

const fixture = fileURLToPath(new URL("./fixtures/blocks.step", import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mill-geomcache-"));
let cache: typeof import("../src/geomcache.ts");

before(async () => {
  await initKernel();
  process.env.MILL_CACHE_DIR = dir;
  cache = await import("../src/geomcache.ts");
  setRefLoader(cache.loadRef);
});
after(() => {
  setRefLoader(null);
  fs.rmSync(dir, { recursive: true, force: true });
});

const refPart = (ref: string): Feature[] => [{ id: "i", type: "import", name: "i", format: "ref", data: ref, source: fixture }];

test("a STEP file read from disk is split into solids in the cache, with the names of the products", { skip: !NATIVE && "native kernel only" }, async () => {
  const split = await cache.splitSTEPFile(fixture);
  assert.equal(split.format, "ref");
  assert.match(split.key, /^[0-9a-f]{32}-2$/); // the parts mended after the read are kept apart from parts read before
  assert.equal(split.places.length, 3);
  assert.deepEqual(split.parts, [0, 1, 2].map((n) => `${split.key}/${n}`));
  for (const ref of split.parts) assert.ok(fs.existsSync(path.join(dir, "parts", split.key, `${ref.split("/")[1]}.bin`)));
  assert.deepEqual(split.names!.solids.map((s) => s.product).sort(), ["Block", "Block", "Pin"]);
  // A part named by reference builds from the cache, as a part with the geometry inside would.
  const eng = new Engine();
  const feats = refPart(split.parts[0]);
  await eng.prepare(feats);
  const built = eng.rebuild(feats, { mesh: true });
  assert.deepEqual(built.errors, {});
  assert.ok(Math.abs(built.volume - 30 * 20 * 10) < 1e-6, `volume ${built.volume}`);
  // The same file is not read a second time: the split is found in the cache.
  const t = performance.now();
  const again = await cache.splitSTEPFile(fixture);
  assert.ok(performance.now() - t < 2000);
  assert.deepEqual(again.parts, split.parts);
  assert.deepEqual(again.places, split.places);
});

test("the parts of an assembly saved before are read again by the first reader, under the key they were saved with", { skip: !NATIVE && "native kernel only" }, async () => {
  const now = await cache.splitSTEPFile(fixture);
  const before = await cache.splitSTEPFile(fixture, true);
  assert.equal(before.key, now.key.replace(/-2$/, ""));
  assert.ok(legacyKey(before.key) && !legacyKey(now.key));
  assert.deepEqual(before.parts, [0, 1, 2].map((n) => `${before.key}/${n}`));
  const volumes = async (refs: string[]): Promise<number[]> => {
    const out: number[] = [];
    for (const ref of refs) {
      const eng = new Engine();
      const feats = refPart(ref);
      await eng.prepare(feats);
      out.push(+eng.rebuild(feats).volume.toFixed(3));
    }
    return out;
  };
  assert.deepEqual(await volumes(before.parts), await volumes(now.parts));
});

test("a part whose geometry is not in the cache reports the missing geometry", { skip: !NATIVE && "native kernel only" }, async () => {
  const eng = new Engine();
  const feats = refPart("0123456789abcdef0123456789abcdef/7");
  await eng.prepare(feats);
  const built = eng.rebuild(feats, { mesh: true });
  assert.ok(Object.values(built.errors)[0]?.startsWith(MISSING_GEOMETRY), JSON.stringify(built.errors));
});

test("the build of a part is kept on disk and read back whole", { skip: !NATIVE && "native kernel only" }, async () => {
  const split = await cache.splitSTEPFile(fixture);
  const feats = refPart(split.parts[1]);
  const opts = { mesh: true, maxTriangles: 40000 };
  assert.equal(cache.meshGet(feats, opts), null);
  const eng = new Engine();
  await eng.prepare(feats);
  const built = eng.rebuild(feats, opts);
  cache.meshPut(feats, opts, built);
  const kept = cache.meshGet(feats, opts)!;
  assert.ok(kept, "the build is in the cache");
  assert.ok(kept.mesh!.positions instanceof Float32Array);
  assert.deepEqual([...kept.mesh!.positions], [...built.mesh!.positions]);
  assert.deepEqual([...kept.mesh!.indices], [...built.mesh!.indices]);
  assert.equal(JSON.stringify(kept.faces), JSON.stringify(built.faces)); // JSON writes -0 as 0
  assert.equal(kept.volume, built.volume);
  // Other options, or other features, are another build.
  assert.equal(cache.meshGet(feats, { mesh: true, maxTriangles: 1000 }), null);
  assert.equal(cache.meshGet(refPart(split.parts[0]), opts), null);
  // Where the STEP file was found does not change the solid.
  assert.ok(cache.meshGet([{ ...feats[0], source: "/elsewhere/blocks.step" } as Feature], opts));
});
