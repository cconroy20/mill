// The copy of an assembly for sharing (electron/shared-copy.cjs): a round trip, and damaged or made-up files that
// are refused before anything is read into memory or written to the cache.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { isShared, writeShared, readShared } = createRequire(import.meta.url)("../electron/shared-copy.cjs");
const REF = "0123abcd/1";

/** A cache with one solid, and a copy for sharing written from that cache. */
async function shared(): Promise<{ file: string; solid: Buffer; text: string }> {
  const dir = mkdtempSync(join(tmpdir(), "mill-share-"));
  const cache = join(dir, "cache");
  mkdirSync(join(cache, "parts", "0123abcd"), { recursive: true });
  const solid = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
  writeFileSync(join(cache, "parts", "0123abcd", "1.bin"), solid);
  const text = JSON.stringify({ format: "mill-assembly", name: "Rig ✓" });
  const file = join(dir, "rig.millasm");
  await writeShared(file, text, [REF], cache);
  return { file, solid, text };
}

/** The pieces of a copy for sharing put together by hand, with lengths that may lie. */
function forged(bodyLen: string, body: string, listLen: string, list: string, rest = Buffer.alloc(0)): string {
  const file = join(mkdtempSync(join(tmpdir(), "mill-share-")), "forged.millasm");
  writeFileSync(file, Buffer.concat([Buffer.from(`MILL-SHARED 1\n${bodyLen}\n${body}\n${listLen}\n${list}`), rest]));
  return file;
}

test("a copy for sharing carries the assembly and its solids to the cache of another computer", async () => {
  const { file, solid, text } = await shared();
  assert.equal(isShared(file), true);
  const other = mkdtempSync(join(tmpdir(), "mill-cache-"));
  assert.equal(await readShared(file, other), text);
  assert.deepEqual(readFileSync(join(other, "parts", "0123abcd", "1.bin")), solid);
});

test("lengths larger than the file, or not plain digits, are refused before any memory or disk is used", async () => {
  const cache = mkdtempSync(join(tmpdir(), "mill-cache-"));
  const list = JSON.stringify([[REF, 10]]);
  const cases = [
    forged("999999999999999", "{}", String(list.length), list),
    forged("1e9", "{}", String(list.length), list),
    forged("2", "{}", "99999999", list),
    forged("2", "{}", String(list.length), list, Buffer.alloc(4)), // the solid claims 10 bytes; the file holds 4
    forged("2", "{}", "8", '{"a": 1}'),
    forged("2", "{}", "12", '[["x", -5]] '),
  ];
  for (const file of cases) await assert.rejects(readShared(file, cache), /not a whole copy for sharing/);
  // Nothing reached the cache, not even a partial file.
  assert.equal(existsSync(join(cache, "parts")) ? readdirSync(join(cache, "parts", "0123abcd")).length : 0, 0);
});

test("a solid named outside the cache is refused", async () => {
  const cache = mkdtempSync(join(tmpdir(), "mill-cache-"));
  const list = JSON.stringify([["../../evil/1", 4]]);
  const file = forged("2", "{}", String(list.length), list, Buffer.alloc(4));
  await assert.rejects(readShared(file, cache), /is not the name of a solid in the cache/);
});
