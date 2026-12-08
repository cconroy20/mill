// Parts by vendor part number (electron/vendors.cjs): the page of a part at each vendor, the part numbers taken,
// and the STEP file found inside a downloaded zip file, stored or deflated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import zlib from "node:zlib";

const require = createRequire(import.meta.url);
const { vendorPage, partNumberOk, stepFromZip } = require("../electron/vendors.cjs");

/** A zip file of the given entries (no CRC: the reader does not check it). */
function zipOf(entries: { name: string; data: Buffer; deflate?: boolean }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const body = e.deflate ? zlib.deflateRawSync(e.data) : e.data;
    const name = Buffer.from(e.name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(e.deflate ? 8 : 0, 8);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(e.deflate ? 8 : 0, 10);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, name, body);
    centrals.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test("the page of a part at each vendor, and the part numbers taken", () => {
  delete process.env.MILL_VENDOR_BASE;
  assert.equal(vendorPage("mcmaster", "91290A115"), "https://www.mcmaster.com/91290A115/");
  assert.equal(vendorPage("thorlabs", "TR2/M"), "https://www.thorlabs.com/thorproduct.cfm?partnumber=TR2%2FM");
  assert.equal(vendorPage("acme", "1"), null);
  for (const bad of ["", "../x", "a b", "x".repeat(41), "<s>"]) assert.equal(partNumberOk(bad), false, bad);
  assert.equal(partNumberOk("KM100"), true);
});

test("the STEP file inside a zip file, stored or deflated, past other entries", () => {
  const step = Buffer.from("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n".repeat(40));
  for (const deflate of [false, true]) {
    const zip = zipOf([
      { name: "README.txt", data: Buffer.from("read me") },
      { name: "__MACOSX/parts/._TR2.step", data: Buffer.from("junk") },
      { name: "parts/TR2.STEP", data: step, deflate },
    ]);
    const got = stepFromZip(zip);
    assert.equal(got.name, "TR2.STEP");
    assert.ok(got.data.equals(step));
  }
  assert.equal(stepFromZip(zipOf([{ name: "a.pdf", data: Buffer.from("x") }])), null);
  assert.equal(stepFromZip(Buffer.from("not a zip file at all, just text")), null);
});
