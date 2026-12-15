// STEP names, structure and colors through XCAF, and IGES in and out. The XCAF reader and the IGES classes are in
// the native kernel only: the WebAssembly build of OpenCASCADE has neither, so those tests skip there and the
// WebAssembly run checks that the fallbacks hold.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { initKernel, NATIVE } from "./setup.ts";
import { R } from "../src/kernel/index.ts";
import { Engine } from "../src/engine.ts";
import { assemblyIGES, igesToSTEP, splitSTEP } from "../src/asmkernel.ts";
import { colorSolids, fromXcaf, groupSolids, nameSolids } from "../src/stepnames.ts";
import { isIges, NO_IGES, stepNameOfIges } from "../src/iges.ts";
import type { Feature } from "../src/model.ts";

before(initKernel);

const box = (x: number, w: number, h = 10) => R.makeBox([x, 0, 0], [x + w, 10, h]);
const volumeOf = async (text: string): Promise<number> => {
  const e = new Engine();
  const feats: Feature[] = [{ id: "i", type: "import", name: "i", format: "step", data: text }];
  await e.prepare(feats);
  const r = e.rebuild(feats);
  assert.deepEqual(r.errors, {});
  return +r.volume.toFixed(3);
};

test("fromXcaf: solids with product names and counted placements, and the product tree", () => {
  // Rig holds Plate and Frame; Frame holds Pin twice. Pin is placed twice, and Plate once.
  const { solids, tree } = fromXcaf({
    top: 0,
    products: [
      { name: "Rig", uses: 1, children: [1, 2], solids: [] },
      { name: "Plate_Default<As Machined>", uses: 1, children: [], solids: [{ faces: 6, color: "#336699" }] },
      { name: "Frame", uses: 1, children: [3, 3], solids: [] },
      { name: "Pin", uses: 2, children: [], solids: [{ faces: 3 }] },
    ],
  });
  assert.deepEqual(solids, [
    { product: "Plate_Default<As Machined>", solid: "", faces: 6, uses: 1, color: "#336699" },
    { product: "Pin", solid: "", faces: 3, uses: 2 },
  ]);
  assert.equal(tree!.name, "Rig");
  assert.deepEqual(tree!.children.map((c) => c.name), ["Plate", "Frame"]);
  assert.deepEqual(tree!.children[1].children.map((c) => c.name), ["Pin", "Pin"]);
  assert.equal(tree!.children[1].children[0], tree!.children[1].children[1]); // one node for a product used twice
  assert.deepEqual(tree!.children[0].faces, [6]);
  assert.equal(fromXcaf({ top: -1, products: [] }).tree, null);
  // Names and colors reach the solids the kernel found, by face count and placements.
  assert.deepEqual(nameSolids(solids, [{ faces: 3, uses: 2 }, { faces: 6, uses: 1 }]), ["Pin", "Plate"]);
  assert.deepEqual(colorSolids(solids, [{ faces: 3, uses: 2 }, { faces: 6, uses: 1 }]), [undefined, "#336699"]);
  // Two products that fit one solid with different colors leave the solid with none.
  const two = [{ product: "A", solid: "", faces: 6, uses: 1, color: "#111111" }, { product: "B", solid: "", faces: 6, uses: 1, color: "#222222" }];
  assert.deepEqual(colorSolids(two, [{ faces: 6, uses: 1 }]), [undefined]);
  assert.deepEqual(colorSolids(two, [{ faces: 6, uses: 1 }], ["B"]), ["#222222"]);
  // A file that gives most of its solids one color, and no solid another (the default of SolidWorks), colors no solid:
  // the parts keep the colors of the palette.
  const plain = [
    { product: "A", solid: "", faces: 6, uses: 1, color: "#cad1ee" },
    { product: "B", solid: "", faces: 3, uses: 2, color: "#cad1ee" },
    { product: "C", solid: "", faces: 9, uses: 1 },
  ];
  assert.deepEqual(colorSolids(plain, [{ faces: 6, uses: 1 }, { faces: 3, uses: 2 }, { faces: 9, uses: 1 }]), [undefined, undefined, undefined]);
  // A second color tells parts apart, and the colors stay.
  const told = [...plain.slice(0, 2), { ...plain[2], color: "#336699" }];
  assert.deepEqual(colorSolids(told, [{ faces: 6, uses: 1 }, { faces: 3, uses: 2 }, { faces: 9, uses: 1 }]), ["#cad1ee", "#cad1ee", "#336699"]);
});

test("IGES files are told by extension or first line", () => {
  assert.ok(isIges("part.IGS", ""));
  assert.ok(isIges("part.iges", ""));
  assert.ok(isIges("noext", `${" ".repeat(72)}S      1\n`));
  assert.ok(isIges("noext", `${" ".repeat(72)}S0000001\n`));
  assert.ok(!isIges("part.step", "ISO-10303-21;"));
  assert.equal(stepNameOfIges("bracket.igs"), "bracket.step");
});

test("a STEP file with colored faces: the solid takes the color most faces have, through XCAF", { skip: !NATIVE }, async () => {
  const blob: Blob = (R as any).exportSTEP([
    { shape: box(0, 40, 5), name: "Plate", faceColors: [1, 2, 3, 4].map((face) => ({ face, color: "#cc3333" })) },
    { shape: box(60, 10, 10), name: "Bar", color: "#336699" },
    { shape: box(90, 10, 10), name: "Mixed", faceColors: [{ face: 1, color: "#33aa33" }] },
    { shape: box(120, 10, 10), name: "Bare" },
  ]);
  const split = await splitSTEP(await blob.text());
  assert.equal(split.places.length, 4);
  const names = split.names!;
  const by = Object.fromEntries(names.solids.map((s) => [s.product, s]));
  assert.equal(by.Plate.color, "#cc3333"); // four faces of six
  assert.equal(by.Bar.color, "#336699"); // the color of the product
  assert.equal(by.Mixed.color, undefined); // one face of six is not the part
  assert.equal(by.Bare.color, undefined);
  assert.deepEqual(names.solids.map((s) => s.faces), [6, 6, 6, 6]);
});

test("a nested STEP assembly: product names, the tree and the placements come from XCAF", { skip: !NATIVE }, async () => {
  const inner = R.makeCompound([box(0, 10), box(20, 10)]);
  const outer = R.makeCompound([inner, box(40, 5, 3)]);
  let text: string = await outer.blobSTEP().text();
  // The kernel numbers the products "<translator> 5", "5.1", "5.1.1"; the names of a CAD program stand in for them.
  const named: Record<string, string> = { "": "Rig", ".1": "Feet", ".1.1": "Left foot", ".1.2": "Right foot", ".2": "Top" };
  text = text.replace(/'Open CASCADE STEP translator [0-9.]+? \d+((?:\.\d+)*)'/g, (_m, tail: string) => `'${named[tail] ?? tail}'`);
  const split = await splitSTEP(text);
  assert.equal(split.places.length, 3);
  const { solids, tree } = split.names!;
  assert.equal(tree!.name, "Rig");
  assert.deepEqual(tree!.children.map((c) => c.name), ["Feet", "Top"]);
  assert.deepEqual(tree!.children[0].children.map((c) => c.name), ["Left foot", "Right foot"]);
  assert.deepEqual(solids.map((s) => s.product).sort(), ["Left foot", "Right foot", "Top"]);
  // The kernel's nesting and the product tree give the sub-assembly and the part names.
  const groups = groupSolids(split.nesting!, tree, split.places.map((p) => split.faces[p.part]));
  assert.deepEqual(groups.groups.map((g) => g.name), ["Feet"]);
  assert.deepEqual([...groups.names].sort(), ["Left foot", "Right foot", "Top"]);
});

test("a part placed twice inside a sub-assembly that is placed twice is counted four times", { skip: !NATIVE }, async () => {
  const pair = R.makeCompound([box(0, 10), box(20, 10)]);
  const text = await R.makeCompound([pair, R.makeCompound([R.makeBox([0, 30, 0], [10, 40, 10]), R.makeBox([20, 30, 0], [30, 40, 10])])]).blobSTEP().text();
  const split = await splitSTEP(text);
  assert.equal(split.places.length, 4);
  assert.deepEqual(split.names!.solids.map((s) => s.uses), [1, 1, 1, 1]);
});

test("STEP files read the same through XCAF as through the plain reader", { skip: !NATIVE }, async () => {
  const text = fs.readFileSync(fileURLToPath(new URL("./fixtures/blocks.step", import.meta.url)), "utf8");
  const a: any = await (R as any).importSTEPXcaf(new Blob([text]));
  const b: any = await R.importSTEP(new Blob([text]));
  assert.equal(a.faces.length, b.faces.length);
  assert.equal(+a.volumeProps.volume.toFixed(6), +b.volumeProps.volume.toFixed(6));
  assert.deepEqual(a.wrapped.xcaf.products.map((p: any) => p.name), ["Block", "Block", "Pin"]);
  // A file that is not STEP fails in both readers.
  await assert.rejects(async () => (R as any).importSTEPXcaf(new Blob(["not a step file"])));
});

test("a file without the curves of its edges on its faces (as SolidWorks writes STEP) is mended after the read", { skip: !NATIVE }, async () => {
  const text = fs.readFileSync(fileURLToPath(new URL("./fixtures/blocks.step", import.meta.url)), "utf8");
  // The edges keep their curves in space only. The round face of the pin needs the curves on the face, which the
  // mending makes: without the mending the pin is not a valid solid.
  const inSpace = new Map([...text.matchAll(/#(\d+)\s*=\s*(?:SURFACE_CURVE|SEAM_CURVE)\s*\(\s*'[^']*'\s*,\s*#(\d+)/g)].map((m) => [m[1], m[2]]));
  const bare = text.replace(/(EDGE_CURVE\s*\(\s*'[^']*'\s*,\s*#\d+\s*,\s*#\d+\s*,\s*)#(\d+)/g, (all, head: string, id: string) => (inSpace.has(id) ? `${head}#${inSpace.get(id)}` : all));
  assert.notEqual(bare, text);
  const built = async (t: string) => {
    const split = await splitSTEP(t);
    const out: string[] = [];
    for (const part of split.parts) {
      const e = new Engine();
      const feats: Feature[] = [{ id: "i", type: "import", name: "i", format: split.format, data: part }];
      await e.prepare(feats);
      const r = e.rebuild(feats);
      out.push(`${r.valid ? "valid" : "not valid"} ${r.volume.toFixed(3)}`);
    }
    return out.sort();
  };
  assert.deepEqual(await built(bare), await built(text));
  assert.ok((await built(bare)).every((p) => p.startsWith("valid")));
});

test("the WebAssembly kernel has no XCAF reader: names come from the text", { skip: NATIVE }, async () => {
  assert.equal((R as any).importSTEPXcaf, undefined);
  const text = fs.readFileSync(fileURLToPath(new URL("./fixtures/blocks.step", import.meta.url)), "utf8");
  const split = await splitSTEP(text);
  assert.equal(split.names, undefined); // the window reads them from the text (stepnames.ts)
  assert.equal(split.places.length, 3);
});

test("IGES out and in: a part keeps its volume and an assembly its parts and places", { skip: !NATIVE }, async () => {
  const plate = box(0, 40, 5);
  const iges: string = await (assemblyIGES([{ id: "a", name: "Plate", body: plate, pos: [0, 0, 0], quat: [0, 0, 0, 1] }]).text());
  assert.ok(isIges("x", iges));
  assert.equal(await volumeOf(await igesToSTEP(iges)), 2000);
  const two = await assemblyIGES([
    { id: "a", name: "Plate", body: plate, pos: [0, 0, 0], quat: [0, 0, 0, 1] },
    { id: "b", name: "Bar", body: box(0, 10), pos: [0, 50, 0], quat: [0, 0, 0, 1] },
  ]).text();
  const split = await splitSTEP(await igesToSTEP(two));
  assert.equal(split.places.length, 2);
  // A part moved by its placement lands where it was placed.
  const moved = await assemblyIGES([{ id: "m", name: "M", body: plate, pos: [0, 100, 0], quat: [0, 0, 0, 1] }]).text();
  const back: any = await (R as any).importIGES(new Blob([moved]));
  assert.equal(+back.boundingBox.bounds[0][1].toFixed(3), 100);
  assert.equal(+back.volumeProps.volume.toFixed(3), 2000);
});

test("a part built in Mill exports to IGES through the engine", { skip: !NATIVE }, async () => {
  const e = new Engine();
  const feats: Feature[] = [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: 5 }] },
    { id: "x", type: "extrude", name: "x", sketch: "s", distance: 20, op: "add" },
  ];
  e.rebuild(feats);
  const text = await e.exportIGES().text();
  const back = await volumeOf(await igesToSTEP(text));
  assert.ok(Math.abs(back - Math.PI * 25 * 20) < 0.5, `volume ${back}`);
});

test("the WebAssembly kernel says that it has no IGES", { skip: NATIVE }, async () => {
  await assert.rejects(() => igesToSTEP("anything"), { message: NO_IGES });
  assert.throws(() => assemblyIGES([{ id: "a", name: "A", body: box(0, 10), pos: [0, 0, 0], quat: [0, 0, 0, 1] }]), { message: NO_IGES });
  const e = new Engine();
  e.rebuild([
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "circle", x: 0, y: 0, r: 5 }] },
    { id: "x", type: "extrude", name: "x", sketch: "s", distance: 20, op: "add" },
  ]);
  assert.throws(() => e.exportIGES(), { message: NO_IGES });
});

// An optional STEP assembly with colors from another CAD program: set MILL_TEST_STEP_ASSEMBLY to its path.
const real = process.env.MILL_TEST_STEP_ASSEMBLY ?? "";
test("a real STEP assembly: XCAF finds a name for every part", { skip: !NATIVE || !real || !fs.existsSync(real) }, async () => {
  const t = performance.now();
  const split = await splitSTEP(fs.readFileSync(real, "utf8"));
  const { solids } = split.names!;
  console.log(`   ${(performance.now() - t).toFixed(0)} ms: ${solids.length} solids, ${solids.filter((s) => s.color).length} colored`);
  assert.ok(solids.length > 0 && solids.every((s) => s.product && s.faces > 0 && s.uses >= 1));
});

