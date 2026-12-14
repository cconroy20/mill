// SolidWorks assemblies (src/sldprt/assembly.ts): the component tree and the placement of each part. The tree here is
// written by hand in the form SolidWorks writes it. With MILL_TEST_SLDASM_DIR naming a folder of real assemblies (not
// part of the repository), each assembly there is also checked against the box SolidWorks stores for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { copyAffixes, fileKey, locateParts, parseComponentTree, partFiles, placements, readAssembly, withAffix } from "../src/sldprt/assembly.ts";
import type { SwAssembly } from "../src/sldprt/assembly.ts";

// A top assembly with a plate, a screw placed twice, and a sub-assembly (a bracket with a pin) placed once. The
// second screw is suppressed; the pin is hidden. Translations are in meters.
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<swSolidWorks xmlns="http://www.solidworks.com/sw2003/schema" swObjCount="20" swVersion="17000">
<swHeader swObjCount="5">
<swFile id="1" swDocType="ASSEMBLY" swPath="C:\\Vault\\Top.SLDASM"/>
<swFile id="2" swDocType="PART" swPath="C:\\Vault\\Plate.SLDPRT"/>
<swFile id="3" swDocType="PART" swPath="C:\\Vault\\Screw &quot;M4&quot;.SLDPRT"/>
<swFile id="4" swDocType="ASSEMBLY" swPath="C:\\Vault\\Bracket.SLDASM"/>
<swFile id="5" swDocType="PART" swPath="C:\\Vault\\Pr\u00e9charg\u00e9.SLDPRT"/>
</swHeader>
<swModelList swObjCount="5">
<swModel id="12" swName="Top" swConfigurationName="Default" swFileRef="2" swBoundingBox="0 0 0 0.1 0.05 0.01"/>
<swModel id="13" swName="Top" swConfigurationName="Default" swFileRef="3" swBoundingBox="-0.002 -0.002 0 0.002 0.002 0.02"/>
<swModel id="15" swName="Top" swConfigurationName="Default" swFileRef="5" swBoundingBox="0 0 0 0.01 0.001 0.001"/>
<swModel id="14" swName="Bracket" swConfigurationName="Default" swFileRef="4" swBoundingBox="0 0 0 0.01 0.001 0.001">
<swReference id="31" swName="Préchargé" swReferenceNumber="1" swIsVirtualComponent="NO" swConfigurationName="Default" swSuppressed="NO" swHidden="YES" swModelRef="15" swTransform="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
</swModel>
<swModel id="11" swName="Top" swConfigurationName="Default" swFileRef="1" swBoundingBox="0 0 0 0.1 0.05 0.03" swAssemblyFeatureEffectedComponents="">
<swReference id="21" swName="Plate" swReferenceNumber="1" swIsVirtualComponent="NO" swConfigurationName="Default" swSuppressed="NO" swHidden="NO" swModelRef="12" swTransform="1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"/>
<swReference id="22" swName="Screw &quot;M4&quot;" swReferenceNumber="1" swIsVirtualComponent="NO" swConfigurationName="Default" swSuppressed="NO" swHidden="NO" swModelRef="13" swTransform="1 0 0 0 0 1 0 0 0 0 1 0 0.01 0.02 0.01 1"/>
<swReference id="23" swName="Screw &quot;M4&quot;" swReferenceNumber="2" swIsVirtualComponent="NO" swConfigurationName="Default" swSuppressed="YES" swHidden="NO" swModelRef="13" swTransform="1 0 0 0 0 1 0 0 0 0 1 0 0.09 0.02 0.01 1"/>
<swReference id="24" swName="Bracket" swReferenceNumber="1" swIsVirtualComponent="NO" swConfigurationName="Default" swSuppressed="NO" swHidden="NO" swModelRef="14" swTransform="0 1 0 0 -1 0 0 0 0 0 1 0 0.05 0 0.01 1"/>
</swModel>
</swModelList>
</swSolidWorks>`;

const near = (a: number[], b: number[], tol = 1e-9) => a.length === b.length && a.every((v, k) => Math.abs(v - b[k]) <= tol);

test("the component tree of an assembly: files, names, flags and sub-assemblies", () => {
  const asm = parseComponentTree(XML);
  assert.deepEqual(asm.box, [0, 0, 0, 0.1, 0.05, 0.03]);
  assert.deepEqual(asm.components.map((c) => c.name), ["Plate<1>", 'Screw "M4"<1>', 'Screw "M4"<2>', "Bracket<1>"]);
  const [plate, screw, screw2, bracket] = asm.components;
  assert.equal(plate.file, "Plate.SLDPRT");
  assert.equal(plate.path, "C:\\Vault\\Plate.SLDPRT");
  assert.equal(screw.file, 'Screw "M4".SLDPRT');
  assert.equal(screw2.suppressed, true);
  assert.equal(bracket.kind, "assembly");
  assert.deepEqual(bracket.children.map((c) => [c.name, c.hidden, c.kind]), [["Préchargé<1>", true, "part"]]);
  assert.deepEqual(plate.box, [0, 0, 0, 0.1, 0.05, 0.01]);
});

test("placements compose down the tree, in millimeters, and leave out suppressed components", () => {
  const list = placements(parseComponentTree(XML));
  assert.deepEqual(list.map((p) => p.component.name), ["Plate<1>", 'Screw "M4"<1>', "Préchargé<1>"]);
  const [plate, screw, pin] = list;
  assert.ok(near(plate.pos, [0, 0, 0]) && near(plate.quat, [0, 0, 0, 1]));
  assert.ok(near(screw.pos, [10, 20, 10]));
  // The bracket is turned a quarter turn about z (x goes to y) and moved to (50, 0, 10) mm: the pin's x axis now runs
  // along y, and the pin's own (10, 0, 0) mm lands at (50, 10, 10) mm.
  assert.ok(near(pin.pos, [50, 0, 10]), String(pin.pos));
  const s = Math.SQRT1_2;
  assert.ok(near(pin.quat, [0, 0, s, s]), String(pin.quat));
  const end = [0, 1, 2].map((r) => pin.matrix[r] * 10 + pin.matrix[12 + r]);
  assert.ok(near(end, [50, 10, 10]), String(end));
  assert.equal(pin.hidden, true);
  assert.deepEqual(pin.within.map((c) => c.name), ["Bracket<1>"]);
  assert.deepEqual(partFiles(list), ["Plate.SLDPRT", 'Screw "M4".SLDPRT', "Préchargé.SLDPRT"]);
});

test("a file name matches its file whatever the case and however the accents are written", () => {
  // The XML writes é as one letter; macOS names the file with e and a combining accent.
  assert.equal(fileKey("Pr\u00e9charg\u00e9.SLDPRT"), fileKey("Pre\u0301charge\u0301.sldprt"));
  assert.notEqual(fileKey("Plate.SLDPRT"), fileKey("Plate2.SLDPRT"));
});

/** The box of all placed parts, from the box SolidWorks stores for each part, in millimeters, and whether every turn is a multiple of a quarter turn. */
function placedBox(asm: SwAssembly) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let square = true;
  let missing = 0;
  for (const p of placements(asm)) {
    const b = p.component.box;
    if (!b) {
      missing++;
      continue;
    }
    for (let k = 0; k < 12; k++) if (k % 4 < 3 && Math.min(Math.abs(p.matrix[k]), Math.abs(Math.abs(p.matrix[k]) - 1)) > 1e-9) square = false;
    for (let c = 0; c < 8; c++) {
      const q = [c & 1 ? b[3] : b[0], c & 2 ? b[4] : b[1], c & 4 ? b[5] : b[2]].map((v) => v * 1000);
      for (let r = 0; r < 3; r++) {
        const v = p.matrix[r] * q[0] + p.matrix[4 + r] * q[1] + p.matrix[8 + r] * q[2] + p.matrix[12 + r];
        lo[r] = Math.min(lo[r], v);
        hi[r] = Math.max(hi[r], v);
      }
    }
  }
  return { lo, hi, square, missing };
}

test("the placed parts of the hand-written assembly fill the box stored for it", () => {
  const asm = parseComponentTree(XML.replace('swSuppressed="YES"', 'swSuppressed="NO"'));
  const { lo, hi } = placedBox(asm);
  assert.ok(near([...lo, ...hi], [0, 0, 0, 100, 50, 30], 1e-9), String([...lo, ...hi]));
});

const dir = process.env.MILL_TEST_SLDASM_DIR;
test("real assemblies: the placed parts fill the box SolidWorks stores for each assembly", { skip: !dir || !existsSync(dir) ? "MILL_TEST_SLDASM_DIR names no folder" : false }, () => {
  let checked = 0;
  for (const name of readdirSync(dir!).filter((n) => /\.sldasm$/i.test(n))) {
    const asm = readAssembly(new Uint8Array(readFileSync(join(dir!, name))));
    const { lo, hi, square, missing } = placedBox(asm);
    if (!asm.box || missing) continue;
    const want = asm.box.map((v) => v * 1000);
    // Where every part sits square to the axes, the boxes agree to a micrometer. With tilted parts the box of a part
    // box is larger than the part, and the stored boxes of SolidWorks need not be the tightest: there the sides of the
    // two boxes agree to 1% of the size of the assembly (85.20.00439 differs by 1.0 mm on one side of 73 mm). A part
    // put in the wrong place or turned the wrong way misses by far more.
    const size = Math.hypot(want[3] - want[0], want[4] - want[1], want[5] - want[2]);
    const tol = square ? 1e-3 : 0.01 * size;
    assert.ok(near([...lo, ...hi], want, tol), `${name}: ${[...lo, ...hi].map((v) => v.toFixed(3))} vs ${want.map((v) => v.toFixed(3))}`);
    checked++;
  }
  assert.ok(checked > 0, "no assembly in the folder has a stored box for every part");
});

test("part files renamed by a copy of the design are found under the new names", () => {
  // A copy made with a date before each name: the assembly still names the files as they were.
  assert.deepEqual(copyAffixes("20261211_VIA000996T.SLDASM"), [["20261211_", ""], ["", "_VIA000996T"]]);
  assert.equal(withAffix("VIA000996T-4.SLDPRT", ["20261211_", ""]), "20261211_VIA000996T-4.SLDPRT");
  assert.equal(withAffix("Plate.SLDPRT", ["", "_rev2"]), "Plate_rev2.SLDPRT");
  const files = ["VIA000996T-4.SLDPRT", "VIA000996T-5.SLDPRT", "Fiber.SLDASM"];
  const disk = (list: string[]) => (n: string) => list.find((d) => fileKey(d) === fileKey(n)) ?? null;
  const copied = locateParts("20261211_VIA000996T.SLDASM", files, disk(["20261211_VIA000996T-4.SLDPRT", "20261211_via000996t-5.sldprt"]));
  assert.deepEqual(copied, { at: ["20261211_VIA000996T-4.SLDPRT", "20261211_via000996t-5.sldprt", null], affix: ["20261211_", ""] });
  // A text after the names, as the assembly carries it.
  assert.deepEqual(locateParts("Mount rev2.SLDASM", ["Plate.SLDPRT"], disk(["Plate rev2.SLDPRT"])).at, ["Plate rev2.SLDPRT"]);
  // A file under the name the assembly gives comes first; no affix is looked for when all are found.
  assert.deepEqual(locateParts("Top_Mount.SLDASM", ["Plate.SLDPRT"], disk(["Plate.SLDPRT", "Top_Plate.SLDPRT"])), { at: ["Plate.SLDPRT"] });
  // An affix that the name of the assembly does not show finds nothing: Top_Plate is another part.
  assert.deepEqual(locateParts("Mount.SLDASM", ["Plate.SLDPRT"], disk(["Top_Plate.SLDPRT"])), { at: [null] });
  // Nor is a file that the assembly names for a part of its own.
  assert.deepEqual(locateParts("Top_Mount.SLDASM", ["Plate.SLDPRT", "Top_Plate.SLDPRT"], disk(["Top_Plate.SLDPRT"])), { at: [null, "Top_Plate.SLDPRT"] });
});

test("an assembly file in the storage of SolidWorks 2015 and later gives its tree", async () => {
  const { makeSldasm, treeXml } = await import("./sldasm-make.mjs");
  const turn = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0.2, 0, 0, 1];
  const one = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const bytes = makeSldasm(treeXml([["Block", "Block.SLDPRT", one], ["Block", "Block.SLDPRT", turn, "hidden"], ["Gone", "Gone.SLDPRT", one, "suppressed"]], { name: "Sub", transform: one, parts: [["Plaque", "Plaque.SLDPRT", turn]] }));
  const list = placements(readAssembly(new Uint8Array(bytes)));
  assert.deepEqual(list.map((p) => [p.component.file, p.hidden, p.within.map((c) => c.name).join("/")]), [["Block.SLDPRT", false, ""], ["Block.SLDPRT", true, ""], ["Plaque.SLDPRT", false, "Sub<1>"]]);
  assert.ok(near(list[1].pos, [200, 0, 0]));
  assert.throws(() => readAssembly(new Uint8Array(16)), /no list of components/);
});

test("an assembly that holds itself, or names one sub-assembly over and over, opens or is refused at once", () => {
  const ref = (to: string, k: number) => `<swReference swModelRef="${to}" swName="${to}" swReferenceNumber="${k}"/>`;
  // A holds B twice and B holds A twice: A is not opened inside itself.
  const cyclic = `<swFile id="f1" swDocType="ASSEMBLY" swPath="C:\\a.SLDASM"/>
<swModel id="top">${ref("A", 1)}</swModel>
<swModel id="A" swFileRef="f1">${ref("B", 1)}${ref("B", 2)}</swModel>
<swModel id="B" swFileRef="f1">${ref("A", 1)}${ref("A", 2)}</swModel>`;
  const t0 = performance.now();
  const asm = parseComponentTree(cyclic);
  const count = (cs: { children: any[] }[]): number => cs.reduce((n, c) => n + 1 + count(c.children), 0);
  assert.equal(count(asm.components), 7);
  // Thirty levels, each naming the next level twice: 2^30 placements in a few hundred bytes.
  const deep = [`<swModel id="top">${ref("m0", 1)}</swModel>`, ...Array.from({ length: 30 }, (_, k) => `<swModel id="m${k}">${ref(`m${k + 1}`, 1)}${ref(`m${k + 1}`, 2)}</swModel>`), `<swModel id="m30"/>`].join("\n");
  assert.throws(() => parseComponentTree(deep), /more than 500,000 components/);
  assert.ok(performance.now() - t0 < 10000, "both end quickly");
});
