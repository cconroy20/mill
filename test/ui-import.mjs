// Opens a STEP file through the file input, then edits the imported part.
// Usage: node test/ui-import.mjs [file.step]   (default: a small part written by the engine)
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { page, shot, settle, errors, browser, server, url, desktop } from "./ui.mjs";

const file = process.argv[2];
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 4).join(" | ")}`); await shot(`fail-import-${name.replace(/\W+/g, "_")}`); }
};
const idle = () => page.waitForFunction(() => window.mill.state.result && !window.mill.viewer.animating, null, { timeout: 120000 });

await page.goto(url);
await page.waitForFunction(() => window.mill && window.mill.state.ready, null, { timeout: 60000 });
// The imports here keep their holes as they are: test/ui-identifyhole.mjs covers Identify Holes on Import.
await page.evaluate(() => localStorage.setItem("mill-identify-holes", "0"));

let stepText;
if (file) stepText = readFileSync(file, "utf8");
else {
  // Build a plate with a hole, export it as STEP, and use that text as the import.
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "src", units: "mm", features: [
    { id: "s1", name: "Sketch 1", type: "sketch", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 50 }, { type: "circle", x: 10, y: 5, r: 8 }] },
    { id: "e1", name: "Extrude 1", type: "extrude", sketch: "s1", distance: 12, op: "add" } ] }));
  await idle();
  stepText = await page.evaluate(async () => new TextDecoder().decode(await window.mill.kernel.exportSTEP()));
}

await step("open a STEP file", async () => {
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "Untitled", units: "mm", features: [] }));
  await settle(500);
  await page.evaluate(() => { window.__rc = window.mill.state.result; });
  await page.setInputFiles("#fileinput", { name: "part.step", mimeType: "model/step", buffer: Buffer.from(stepText) });
  await page.waitForFunction(() => window.mill.state.doc.features[0]?.type === "import", null, { timeout: 30000 });
  await page.waitForFunction(() => window.mill.state.result && window.mill.state.result !== window.__rc && window.mill.state.doc.features.length === 1, null, { timeout: 120000 });
  await idle(); await settle(600);
  const r = await page.evaluate(() => { const r = window.mill.state.result; return { errors: r.errors, volume: r.volume, faces: r.faces.length, valid: r.valid, ms: r.ms, tris: r.mesh.indices.length / 3 }; });
  console.log("import", JSON.stringify(r));
  assert.deepEqual(Object.keys(r.errors ?? {}), []);
  assert.ok(r.volume > 0 && r.faces > 0);
  if (!file) assert.ok(Math.abs(r.volume - (80 * 50 * 12 - Math.PI * 64 * 12)) < 1);
  await shot("import-1-opened");
});

await step("views of the imported part", async () => {
  for (const v of ["front", "top", "right", "iso"]) {
    await page.evaluate((n) => window.mill.viewer.view(n, false), v); await settle(300);
    const cov = await page.evaluate(() => { const { data } = window.mill.viewer.readPixels(); let c = 0; for (let i = 3; i < data.length; i += 4) if (data[i] > 127) c++; return c / (data.length / 4); });
    assert.ok(cov > 0.02, `${v} view coverage ${cov}`);
    await shot(`import-2-${v}`);
  }
});

await step("hover picks a face of the imported part", async () => {
  const box = await page.locator("#canvas").boundingBox();
  let hit = null;
  for (const [fx, fy] of [[0.45, 0.5], [0.4, 0.45], [0.5, 0.55], [0.35, 0.5], [0.45, 0.4]]) {
    await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy); await settle(120);
    hit = await page.evaluate(([x, y]) => window.mill.viewer.pick(x, y, { faces: true, edges: true }) ?? null, [box.x + box.width * fx, box.y + box.height * fy]);
    if (hit) break;
  }
  assert.ok(hit, "no face or edge under the pointer");
});

if (!file) await step("cut a pocket in the imported part and save a round trip", async () => {
  await page.evaluate(() => {
    const d = structuredClone(window.mill.state.doc);
    d.features.push({ id: "s2", name: "Sketch 1", type: "sketch", plane: { kind: "base", name: "XY", offset: 12 }, profiles: [{ type: "rect", x: -20, y: 0, w: 20, h: 20 }] });
    d.features.push({ id: "c2", name: "Cut 1", type: "extrude", sketch: "s2", distance: 5, op: "cut" });
    window.__rc = window.mill.state.result;
    window.mill.setDocument(d);
  });
  await page.waitForFunction(() => window.mill.state.result !== window.__rc, null, { timeout: 60000 });
  await idle();
  const r = await page.evaluate(() => ({ v: window.mill.state.result.volume, e: window.mill.state.result.errors }));
  console.log("after cut", JSON.stringify(r));
  assert.ok(Math.abs(r.v - (80 * 50 * 12 - Math.PI * 64 * 12 - 20 * 20 * 5)) < 1, `volume ${r.v}`);
  await shot("import-3-cut");
});

await step("a DXF file opens as a profile of a new part, and extrudes into a plate with a hole", async () => {
  const line = (a, b) => `0\nLINE\n8\n0\n10\n${a[0]}\n20\n${a[1]}\n11\n${b[0]}\n21\n${b[1]}\n`;
  const dxf = `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${line([0, 0], [40, 0])}${line([40, 0], [40, 30])}${line([40, 30], [0, 30])}${line([0, 30], [0, 0])}0\nCIRCLE\n8\n0\n10\n20\n20\n15\n40\n5\n0\nTEXT\n8\n0\n10\n0\n20\n0\n40\n3\n1\nPLATE\n0\nENDSEC\n0\nEOF\n`;
  // From an empty part: the drawing becomes the first profile of that part, named for the file.
  await page.evaluate(() => window.mill.runCommand("new")); await settle(600);
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "plate.dxf", text, path: null }), dxf);
  await page.waitForFunction(() => window.mill.state.doc.name === "plate" && window.mill.state.doc.features.length === 1, null, { timeout: 20000 }); await settle(600);
  const f = await page.evaluate(() => window.mill.state.doc.features[0]);
  assert.equal(f.type, "sketch");
  assert.equal(f.name, "Profile 1");
  assert.deepEqual(f.profiles.map((p) => p.type).sort(), ["circle", "poly"]);
  const toast = await page.textContent("#toast");
  assert.match(toast, /Imported 2 closed outlines from plate\.dxf, with lengths in mm\. Left out: 1 TEXT\./);
  assert.doesNotMatch(toast, /Sketch/);
  await shot("import-5-dxf-profile");
  // The profile is selected: Extrude makes the plate.
  await page.evaluate(() => window.mill.actions.toolExtrude("add")); await settle(500);
  const field = page.locator('#inspector input[data-key="distance"]');
  await field.fill("4"); await field.press("Enter");
  await page.waitForFunction(() => window.mill.state.result?.volume > 0, null, { timeout: 20000 }); await settle(400);
  const v = await page.evaluate(() => window.mill.state.result.volume);
  assert.ok(Math.abs(v - (1200 - Math.PI * 25) * 4) < 1e-3, `volume ${v}`);
});

await step("an SVG file joins the part in view as one more profile, in millimeters", async () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20"><circle cx="10" cy="10" r="3"/><path d="M2 2H8V8H2Z"/></svg>`;
  const tabs = await page.evaluate(() => window.mill.tabs.list().length);
  await page.keyboard.press("Escape"); await settle(200);
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "mark.svg", text, path: null }), svg);
  await page.waitForFunction(() => window.mill.state.doc.features.filter((q) => q.type === "sketch").length === 2, null, { timeout: 20000 }); await settle(500);
  assert.equal(await page.evaluate(() => window.mill.tabs.list().length), tabs, "no new tab");
  const f = await page.evaluate(() => window.mill.state.doc.features.filter((q) => q.type === "sketch")[1]);
  assert.deepEqual(f.profiles.map((p) => p.type).sort(), ["circle", "poly"]);
  // The circle sits 10 mm in from the left and 10 mm up from the bottom of the page.
  const c = f.profiles.find((p) => p.type === "circle");
  assert.ok(Math.abs(c.x - 10) < 1e-9 && Math.abs(c.y - 10) < 1e-9 && Math.abs(c.r - 3) < 1e-9);
  assert.match(await page.textContent("#toast"), /Imported 2 closed outlines from mark\.svg, with lengths in mm\./);
});

await step("a STEP file of surfaces opens as a surface body, drawn, with no volume and no mass", async () => {
  // The kernel writes each of the five faces as a product of its own, so the file opens as an assembly. The built-in
  // kernel of the browser keeps the surfaces of such a file as one part.
  const text = readFileSync(new URL("./fixtures/open-box.step", import.meta.url), "utf8");
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "lidless.step", text, path: null }), text);
  await page.waitForFunction(() => window.mill.asm.active && window.mill.asm.asm.instances.length === 1 && window.mill.viewer.placed.size === 1, null, { timeout: 60000 });
  await settle(500);
  const r = await page.evaluate(() => { const a = window.mill.asm; const r = a.built.get(a.asm.instances[0].part).result; return { errors: r.errors, surface: r.surface, volume: r.volume, faces: r.faces.length, size: [0, 1, 2].map((k) => r.bbox.max[k] - r.bbox.min[k]) }; });
  assert.deepEqual(r.errors, {});
  assert.equal(r.surface, true);
  assert.equal(r.volume, 0);
  assert.equal(r.faces, 5);
  assert.deepEqual(r.size.map((v) => +v.toFixed(6)), [40, 20, 10]);
  // No mass in the totals, and the overlap check passes the surface by.
  assert.doesNotMatch(await page.textContent("#partinfo"), /Mass/);
});

await step("in a section a surface body is cut, but only closed solids count for the fill of the cut", async () => {
  // A solid block beside the open box; the open box would upset the count for the block if the box took part.
  await page.evaluate(() => window.mill.asm.addDocument({ format: "mill-part", version: 1, name: "Block", units: "mm", features: [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 30, h: 30 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 10, op: "add" }] }));
  await page.waitForFunction(() => window.mill.viewer.placed.size === 2, null, { timeout: 60000 }); await settle(400);
  await page.click("#sectionbtn"); await settle(500);
  const stencils = await page.evaluate(() => { const a = window.mill.asm; const v = window.mill.viewer; return a.asm.instances.map((i) => [a.built.get(i.part).result.surface ? "surface" : "solid", v.placed.get(i.id).group.children.filter((c) => c.material?.stencilWrite && !c.material.colorWrite).length, v.placed.get(i.id).group.children.filter((c) => c.material?.stencilWrite && c.material.colorWrite).length]); });
  // Per part: the two stencil passes (no color) and the cut face in the color of the part. A surface body has neither.
  assert.deepEqual(stencils, [["surface", 0, 0], ["solid", 2, 1]]);
  await page.click("#sectionbtn"); await settle(300);
});

// The stored solid of ctc_02 as the WASM kernel measures it.
const VOLUME = 47102722.25;
await step("a SolidWorks part opens as an imported solid, through the file input and as bytes from the desktop app", async () => {
  // The NIST parts all rebuild as features now: the reader is made to stop, as on a part with a feature Mill does not
  // read, so that the part opens as the stored solid.
  const name = "nist_ctc_02_asme1_rc_sw1802.SLDPRT";
  const bytes = readFileSync(new URL(`./fixtures/sldprt/${name}`, import.meta.url));
  await page.evaluate(() => { const k = window.mill.kernel; k.__features = k.sldprtFeatures; k.sldprtFeatures = async () => ({ ok: false, features: [], failed: { name: "Fillet4", reason: "Mill does not read this kind of feature yet" }, notes: [] }); });
  await page.evaluate(() => localStorage.setItem("mill-identify-holes", "1"));
  try {
  const opened = async () => {
    await page.waitForFunction((name) => window.mill.state.doc.features[0]?.type === "import" && window.mill.state.doc.features[0].name === `Import ${name.replace(/\.SLDPRT$/, "")}` && window.mill.state.result?.faces.length > 400 && /^Imported/.test(document.querySelector("#toast").textContent), name, { timeout: 180000 });
    await idle(); await settle(300);
    return page.evaluate(() => { const s = window.mill.state, r = s.result; return { errors: r.errors, volume: r.volume, faces: r.faces.length, types: s.doc.features.map((f) => f.type), toast: document.querySelector("#toast").textContent }; });
  };
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "Untitled", units: "mm", features: [] }));
  await settle(300);
  await page.setInputFiles("#fileinput", { name, mimeType: "application/octet-stream", buffer: bytes });
  let r = await opened();
  console.log("ctc_02 as a solid", JSON.stringify({ ...r, toast: undefined }));
  assert.deepEqual(Object.keys(r.errors ?? {}), []);
  assert.ok(Math.abs(r.volume - VOLUME) < 50, `volume ${r.volume}`);
  assert.match(r.toast, /Imported nist_ctc_02_asme1_rc_sw1802\.SLDPRT as a solid\. The features stop at Fillet4: Mill does not read this kind of feature yet\. Blends and some curved edges are close approximations/);
  // A solid this large keeps its round holes on opening; the note counts the holes left.
  assert.ok(!r.types.includes("hole"), r.types.join(" "));
  assert.match(r.toast, /Tools > Identify Holes makes Hole features of the \d+ round holes of the solid$/);
  // The desktop app hands over the bytes of a part file opened from the Finder.
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "Untitled", units: "mm", features: [] }));
  await settle(300);
  await page.evaluate(([name, b]) => window.mill.runCommand("open-document", { name, text: null, path: null, bytes: new Uint8Array(b) }), [name, [...bytes]]);
  r = await opened();
  assert.ok(Math.abs(r.volume - VOLUME) < 50, `volume ${r.volume}`);
  // A file that is not a SolidWorks part gives a message.
  await page.setInputFiles("#fileinput", { name: "fake.SLDPRT", mimeType: "application/octet-stream", buffer: Buffer.from("not a part") });
  await page.waitForFunction(() => /fake\.SLDPRT holds no solid that Mill can read/.test(document.querySelector("#toast").textContent), null, { timeout: 30000 });
  } finally {
    await page.evaluate(() => { const k = window.mill.kernel; k.sldprtFeatures = k.__features; localStorage.setItem("mill-identify-holes", "0"); });
  }
});

await step("a SolidWorks part whose features rebuild the stored solid opens as editable features", async () => {
  const name = "nist_ctc_01_asme1_rd_sw1802.SLDPRT";
  const bytes = readFileSync(new URL(`./fixtures/sldprt/${name}`, import.meta.url));
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "Untitled", units: "mm", features: [] }));
  await settle(300);
  await page.setInputFiles("#fileinput", { name, mimeType: "application/octet-stream", buffer: bytes });
  await page.waitForFunction(() => window.mill.state.doc.features.length === 14 && window.mill.state.result?.volume > 0, null, { timeout: 180000 });
  await idle(); await settle(300);
  const r = await page.evaluate(() => { const s = window.mill.state; return { name: s.doc.name, types: s.doc.features.map((f) => f.type), errors: s.result.errors, volume: s.result.volume, toast: document.querySelector("#toast").textContent }; });
  assert.equal(r.name, "nist_ctc_01_asme1_rd_sw1802");
  assert.ok(!r.types.includes("import"), r.types.join(" "));
  assert.deepEqual(Object.keys(r.errors ?? {}), []);
  assert.ok(Math.abs(r.volume - 14642817.64) < 1, `volume ${r.volume}`);
  assert.match(r.toast, /Opened nist_ctc_01_asme1_rd_sw1802\.SLDPRT as editable features/);
  await shot("import-sldprt-features");
});

await step("a part opened from a STEP file is laid on its ground, with the Orient in the list", async () => {
  // A plate standing on edge (drawn on YZ: 80 along y, 50 along z, 12 thick), written to a STEP file.
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "edge", units: "mm", features: [
    { id: "s", type: "sketch", name: "s", plane: { kind: "base", name: "YZ" }, profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 50 }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: 12, op: "add" }] }));
  await idle();
  const text = await page.evaluate(async () => new TextDecoder().decode(await window.mill.kernel.exportSTEP()));
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "Untitled", units: "mm", features: [] }));
  await settle(300);
  await page.setInputFiles("#fileinput", { name: "standing.step", mimeType: "model/step", buffer: Buffer.from(text) });
  await page.waitForFunction(() => window.mill.state.doc.name === "standing" && window.mill.state.doc.features.length === 2 && window.mill.state.result?.bbox, null, { timeout: 60000 });
  await idle(); await settle(300);
  const r = await page.evaluate(() => { const s = window.mill.state; return { types: s.doc.features.map((f) => f.type), errors: s.result.errors, bbox: s.result.bbox, undo: s.undo.length }; });
  assert.deepEqual(r.types, ["import", "orient"]);
  assert.deepEqual(Object.keys(r.errors ?? {}), []);
  const d = r.bbox.max.map((x, k) => x - r.bbox.min[k]);
  assert.ok(Math.abs(d[0] - 80) < 1e-3 && Math.abs(d[1] - 50) < 1e-3 && Math.abs(d[2] - 12) < 1e-3, d.join(" "));
  assert.ok(Math.abs(r.bbox.min[2]) < 1e-6);
  assert.equal(r.undo, 0); // the Orient comes with the file, not as an undo step
  await shot("import-grounded");
});

await step("IGES: the file input takes IGES files, and the browser kernel says it has no IGES reader or writer", async () => {
  assert.match(await page.getAttribute("#fileinput", "accept"), /\.igs,\.iges/);
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "Untitled", units: "mm", features: [] }));
  await settle(300);
  // The native kernel reads IGES (a real file is in the unit tests), so only the browser kernel refuses this one.
  if (!desktop) {
    await page.setInputFiles("#fileinput", { name: "bracket.igs", mimeType: "model/iges", buffer: Buffer.from(`${" ".repeat(72)}S      1\n`) });
    await page.waitForFunction(() => /IGES files need the native kernel/.test(document.querySelector("#toast").textContent), null, { timeout: 30000 });
  }
  // The Export menu lists IGES only where the kernel can write it.
  await page.evaluate(() => window.mill.setDocument({ format: "mill-part", version: 1, name: "src", units: "mm", features: [
    { id: "s1", name: "Sketch 1", type: "sketch", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 20, h: 20 }] },
    { id: "e1", name: "Extrude 1", type: "extrude", sketch: "s1", distance: 5, op: "add" } ] }));
  await idle();
  await page.click('[data-tool="Export"]');
  const items = await page.locator("#menu button").allInnerTexts();
  assert.ok(items.some((t) => /^STEP/.test(t)), items.join(" | "));
  assert.equal(items.some((t) => /^IGES/.test(t)), desktop, items.join(" | "));
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
