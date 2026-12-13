// The SolidWorks part reader (src/sldprt): two NIST parts converted to STEP and read back by the STEP import.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { R } from "../src/kernel/index.ts";
import { looksLikeSldprt, sldprtToStep, SldprtError } from "../src/sldprt/index.ts";
import { extractTransmits, liveConfig, livePartition, partitionConfig, readPartition } from "../src/sldprt/container.ts";
import type { Transmit } from "../src/sldprt/container.ts";
import { solidFaces } from "../src/sldprt/faces.ts";

const dir = new URL("./fixtures/sldprt/", import.meta.url);
const part = (name: string) => new Uint8Array(readFileSync(new URL(name, dir)));

async function imported(step: string) {
  const f = { id: "i", type: "import", name: "i", format: "step", data: step } as any;
  const eng = new Engine();
  await eng.prepare([f]);
  const r = eng.rebuild([f]);
  assert.equal(Object.keys(r.errors).length, 0, JSON.stringify(r.errors));
  return eng;
}

// Volumes in mm3. ftc_11 matches the STEP file that NIST published with the part. ctc_05 is a regression value: the
// blends are spline fits, and NIST's STEP file of ctc_05 holds 1.05% more volume (the SolidWorks model and the
// published STEP file may also differ there).
const CASES = [
  { file: "nist_ftc_11_asme1_rb_sw1802.SLDPRT", faces: 6, volume: 5129.39, approximated: false },
  { file: "nist_ctc_05_asme1_rd_sw1802.SLDPRT", faces: 156, volume: 12694909.51, approximated: true },
];

for (const c of CASES) {
  test(`SolidWorks part ${c.file} opens as one solid`, async () => {
    await initKernel();
    const bytes = part(c.file);
    assert.ok(looksLikeSldprt(bytes));
    const r = sldprtToStep(bytes, c.file);
    assert.equal(r.solids, 1);
    assert.equal(r.faces, c.faces);
    assert.equal(r.format, "sw3d");
    assert.ok(r.step.startsWith("ISO-10303-21;"));
    assert.equal(r.warnings.some((w) => /approx/i.test(w)), c.approximated, r.warnings.join("\n"));
    // The same bytes give the same text.
    assert.equal(sldprtToStep(bytes, c.file).step, r.step);
    const eng = await imported(r.step);
    assert.equal(eng.body.faces.length, c.faces);
    const v = R.measureVolume(eng.body);
    assert.ok(Math.abs(v - c.volume) < 1e-6 * c.volume, `volume ${v}`);
    eng.dispose();
  });
}

test("a file that is not a SolidWorks part gives an error code", () => {
  const text = new TextEncoder().encode("ISO-10303-21;\nHEADER;\nENDSEC;\n");
  assert.equal(looksLikeSldprt(text), false);
  assert.throws(() => sldprtToStep(text), (e: any) => e instanceof SldprtError && e.code === "no_parasolid_geometry");
});

// The solid of ftc_11 sits in the first 16 kB of the file: a shorter file has no solid, and a longer one converts.
test("a cut-short SolidWorks part gives an error code or the whole solid, never a crash", () => {
  const bytes = part(CASES[0].file);
  for (let n = 64; n < 20000; n += 997) {
    let r = null;
    try {
      r = sldprtToStep(bytes.slice(0, n));
    } catch (e: any) {
      assert.ok(e instanceof SldprtError && typeof e.code === "string", `${n} bytes: ${e}`);
    }
    if (r) assert.equal(r.faces, 6);
  }
  assert.throws(() => sldprtToStep(bytes.slice(0, 64)), (e: any) => e instanceof SldprtError && e.code === "no_parasolid_geometry");
});

test("the variable-radius fillets of ftc_07 list their edges and two radii for each edge", async () => {
  const { readStream } = await import("../src/sldprt/container.ts");
  const { solidFaces } = await import("../src/sldprt/faces.ts");
  const { readTree } = await import("../src/sldprt/tree.ts");
  const bytes = part("nist_ftc_07_asme1_rd_sw1802.SLDPRT");
  const tree = readTree(readStream(bytes, "Contents/Config-0-ResolvedFeatures")!, solidFaces(bytes));
  const vars = tree.features.filter((f) => f.record.cls === "VarFillet_c");
  assert.deepEqual(vars.map((f) => f.record.name), ["VarFillet1", "VarFillet3"]);
  for (const f of vars) {
    assert.equal(f.edges!.length, f.ownFaces!.length - 1);
    const radii = Object.keys(f.params).filter((k) => /^D0\d*$/.test(k));
    assert.equal(radii.length, 2 * f.edges!.length, "two radii for each edge: D0, D01, D02, ...");
  }
  // VarFillet1: 12.8995 and 12.7 mm, alternating.
  const p = vars[0].params;
  assert.ok(Math.abs(p.D0 * 1000 - 12.8995) < 1e-3 && Math.abs(p.D01 * 1000 - 12.7) < 1e-9);
});

test("a reference plane gives its offset from the plane it was made from", async () => {
  const { readStream } = await import("../src/sldprt/container.ts");
  const { solidFaces } = await import("../src/sldprt/faces.ts");
  const { readTree } = await import("../src/sldprt/tree.ts");
  const offsets = (file: string) => {
    const bytes = part(file);
    const tree = readTree(readStream(bytes, "Contents/Config-0-ResolvedFeatures")!, solidFaces(bytes));
    return new Map([...tree.planes.values()].map((p) => [p.name, p.offset]));
  };
  const near = (a: number | undefined, b: number, tol = 1e-9) => a !== undefined && Math.abs(a - b) < tol;
  assert.ok(near(offsets("nist_ctc_03_asme1_rc_sw1802.SLDPRT").get("Plane1"), 425.45));
  const ftc06 = offsets("nist_ftc_06_asme1_rd_sw1802.SLDPRT");
  assert.ok(near(ftc06.get("Plane2"), -247.65) && near(ftc06.get("Plane4"), 76.2));
  assert.ok(near(offsets("nist_ftc_11_asme1_rb_sw1802.SLDPRT").get("Plane2"), -41.9409, 1e-4));
  // A plane at an angle has no offset run; the standard planes have none.
  const ftc09 = offsets("nist_ftc_09_asme1_rd_sw1802.SLDPRT");
  assert.equal(ftc09.get("Plane1"), undefined);
  assert.equal(ftc09.get("Front Plane"), undefined);
});

test("a crafted part file cannot inflate past the declared size of a section or the budget of the file", async () => {
  const { deflateSync } = await import("fflate");
  const { readStream, extractTransmits, inflateBudget } = await import("../src/sldprt/container.ts");
  const name = "Contents/Bomb";
  const swap = (c: number) => ((c << 4) | (c >> 4)) & 255;
  // A section of the 2015+ storage: a marker, sizes, the name with its nibbles swapped, then raw deflate data.
  const bodies = new Map<number, Uint8Array>();
  const section = (declared: number, size: number): Uint8Array => {
    if (!bodies.has(size)) bodies.set(size, deflateSync(new Uint8Array(size), { level: 9 }));
    const body = bodies.get(size)!;
    const head = new Uint8Array(26 + name.length);
    head.set([0x14, 0x00, 0x06, 0x00, 0x08, 0x00]);
    const dv = new DataView(head.buffer);
    dv.setUint32(14, body.length, true);
    dv.setUint32(18, declared, true);
    dv.setUint32(22, name.length, true);
    for (let k = 0; k < name.length; k++) head[26 + k] = swap(name.charCodeAt(k));
    const out = new Uint8Array(head.length + body.length);
    out.set(head);
    out.set(body, head.length);
    return out;
  };
  const join = (parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) (out.set(p, o), (o += p.length));
    return out;
  };
  // An honest section reads back whole.
  assert.equal(readStream(section(5000, 5000), name)?.length, 5000);
  // A section that declares 100 bytes and holds 50 MB is not read.
  const t0 = performance.now();
  assert.equal(readStream(section(100, 50e6), name), null);
  // Six sections that each declare and hold 190 MB (1.1 GB from approximately 1 MB of file) stop at the budget.
  const bomb = join(Array.from({ length: 6 }, () => section(190e6, 190e6)));
  assert.ok(inflateBudget(bomb.length).left < 190e6);
  assert.equal(readStream(bomb, name), null);
  assert.equal(extractTransmits(bomb), null);
  assert.ok(performance.now() - t0 < 20000, "the reads end quickly");
});

test("the live partition: the active configuration when marked, else the most faces, and one answer for every reader", () => {
  const a = extractTransmits(part("nist_ctc_05_asme1_rd_sw1802.SLDPRT"))!;
  const b = extractTransmits(part("nist_ftc_11_asme1_rb_sw1802.SLDPRT"))!;
  const big = (e: typeof a) => e.transmits.filter((t) => t.kind === "partition").sort((x, y) => readPartition(y).faces - readPartition(x).faces)[0];
  const first = big(a);
  const second = big(b);
  assert.ok(readPartition(first).faces > readPartition(second).faces && readPartition(second).faces > 0);
  // Two configurations: Config-0 holds the smaller solid and Config-1 the larger one, so the size rule disagrees with a marker on 0.
  const small0 = { ...second, format: "ole2" as const, location: "Config-0-Partition" };
  const large1 = { ...first, format: "ole2" as const, location: "Config-1-Partition" };
  const empty = ext0("Config-2-Partition", a);
  const ext = { format: "ole2" as const, transmits: [small0, large1, empty] };
  const bytes = new Uint8Array(0);
  assert.equal(livePartition(bytes, ext, null), large1, "no marker: the most faces");
  assert.equal(livePartition(bytes, ext, 1), large1);
  assert.equal(livePartition(bytes, ext, 0), small0, "the marker wins over the size");
  assert.equal(livePartition(bytes, ext, 2), large1, "a marked partition with no faces falls back to the size rule");
  assert.equal(livePartition(bytes, ext, 7), large1, "a marker with no partition falls back to the size rule");
  assert.equal(partitionConfig(bytes, small0), 0);
  assert.equal(partitionConfig(bytes, large1), 1);
});

test("the converter, the faces of the live solid and the feature reader all use the partition that livePartition takes", () => {
  for (const f of ["nist_ftc_11_asme1_rb_sw1802.SLDPRT", "nist_ctc_05_asme1_rd_sw1802.SLDPRT", "nist_ftc_09_asme1_rd_sw1802.SLDPRT"]) {
    const bytes = part(f);
    const live = livePartition(bytes, extractTransmits(bytes)!)!;
    assert.equal(sldprtToStep(bytes, f).modelerVersion, readPartition(live).xt!.modelerVersion, f);
    assert.equal(solidFaces(bytes)!.faces.length, [...readPartition(live).xt!.nodes.values()].filter((n) => n.type === 14).length, f);
    assert.equal(liveConfig(bytes), partitionConfig(bytes, live) ?? 0, f);
  }
});

function ext0(location: string, e: { transmits: Transmit[] }): Transmit {
  const t = e.transmits.filter((x) => x.kind === "partition").sort((x, y) => readPartition(x).faces - readPartition(y).faces)[0];
  return { ...t, format: "ole2", location, data: t.data.slice() };
}
