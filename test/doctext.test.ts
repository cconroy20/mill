// The text of a document for undo: large strings are kept once and come back as the same string.
import { test } from "node:test";
import assert from "node:assert/strict";
import { blobCount, docParse, docText, pruneBlobs } from "../src/doctext.ts";

test("a large string is written as a token and parsed back to the same text", () => {
  const big = "ISO-10303-21;".padEnd(200000, "x");
  const doc = { name: "p", features: [{ type: "import", data: big }, { type: "extrude", distance: 5 }] };
  const t1 = docText(doc);
  const t2 = docText(doc);
  assert.ok(t1.length < 300, `short text: ${t1.length}`);
  assert.equal(t1, t2, "equal documents give equal text");
  const back = docParse<typeof doc>(t1);
  assert.equal(back.features[0].data, big);
  assert.deepEqual(back, doc);
  assert.equal(docText(back), t1, "the parsed document writes the same text");
  assert.notEqual(docText({ ...doc, name: "q" }), t1);
});

test("small strings and plain JSON pass through; prune forgets unused strings and keeps used ones", () => {
  assert.deepEqual(docParse(JSON.stringify({ a: "b", n: [1, 2] })), { a: "b", n: [1, 2] });
  const a = "a".repeat(70000);
  const b = "b".repeat(70000);
  const ta = docText({ d: a });
  docText({ d: b });
  pruneBlobs([ta]);
  assert.equal(blobCount(), 1);
  assert.equal(docParse<{ d: string }>(ta).d, a);
  pruneBlobs([]);
  assert.throws(() => docParse(ta), /no longer kept/);
});
