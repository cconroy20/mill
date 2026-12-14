// Opens a SolidWorks assembly in the desktop app: the part files are found beside the assembly by name (in a folder
// below it, under another case and another way of writing an accent), read as features, and placed where the
// assembly places them, with a sub-assembly, a hidden part, a suppressed part and a missing file.
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeSldasm, treeXml } from "./sldasm-make.mjs";
// The app runs out of sight (no window in view, no Dock icon); MILL_SHOW=1 shows it.
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2]; // optional: path to a packaged executable
const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "fixtures", "sldprt");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-sldasm-profile-"));
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mill-sldasm-"));
fs.mkdirSync(path.join(folder, "parts"));
// The assembly names "Block.SLDPRT" and "Plaque é.SLDPRT" (é as one letter); the files are block.sldprt, beside
// it, and parts/Plaque e + accent.SLDPRT.
fs.copyFileSync(path.join(fixtures, "nist_ctc_01_asme1_rd_sw1802.SLDPRT"), path.join(folder, "block.sldprt"));
fs.copyFileSync(path.join(fixtures, "nist_ftc_11_asme1_rb_sw1802.SLDPRT"), path.join(folder, "parts", "Plaque é.SLDPRT"));
const one = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
// A quarter turn about z (x goes to y), then 200 mm along x.
const turn = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0.2, 0, 0, 1];
const xml = treeXml(
  [["Block", "Block.SLDPRT", one], ["Block", "Block.SLDPRT", turn, "hidden"], ["Away", "Away.SLDPRT", one, "suppressed"], ["Gone", "Gone.SLDPRT", one]],
  { name: "Sub", transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0.1, 1], parts: [["Plaque é", "Plaque é.SLDPRT", turn]] },
);
const asmPath = path.join(folder, "Top.SLDASM");
fs.writeFileSync(asmPath, makeSldasm(xml));

const extra = process.platform === "linux" ? ["--no-sandbox"] : [];
if (process.env.MILL_SOFT_GL) extra.push("--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist");
const app = await electron.launch(appPath ? { executablePath: appPath, args: [`--user-data-dir=${profile}`, ...extra] } : { args: [".", `--user-data-dir=${profile}`, ...extra] });
const page = await app.firstWindow();
const errors = [];
// A build machine with no graphics card cannot always make a WebGL context for the view: not a fault of the import.
page.on("console", (m) => { if (m.type() === "error" && !/WebGL context/.test(m.text())) errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
try {
  await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 240000 });
  await page.evaluate((p) => window.millNative.openPath(p), asmPath);
  await page.waitForFunction(() => window.mill.asm.asm?.name === "Top" && /^Opened Top/.test(document.getElementById("toast")?.textContent ?? ""), null, { timeout: 300000 });
  const seen = await page.evaluate(() => {
    const a = window.mill.asm.asm;
    const group = (id) => a.groups?.find((g) => g.id === id)?.name ?? "";
    return {
      parts: a.parts.map((p) => ({ name: p.name, source: p.source, features: p.doc.features.map((f) => f.type) })),
      instances: a.instances.map((i) => ({ part: a.parts.find((p) => p.id === i.part).name, pos: i.pos, quat: i.quat, hidden: !!i.hidden, group: group(i.group) })),
      toast: document.getElementById("toast").textContent,
    };
  });
  console.log(seen.toast);
  assert.deepEqual(seen.parts.map((p) => [p.name, p.source]), [["Block", "Block.SLDPRT"], ["Plaque é", "Plaque é.SLDPRT"]]);
  // Both NIST parts rebuild as features: no part is an imported solid.
  for (const p of seen.parts) assert.ok(!p.features.includes("import") && p.features.length > 1, `${p.name}: ${p.features}`);
  const near = (a, b) => a.every((v, k) => Math.abs(v - b[k]) < 1e-6);
  const s = Math.SQRT1_2;
  const [b1, b2, pl] = seen.instances;
  assert.equal(seen.instances.length, 3);
  assert.ok(b1.part === "Block" && !b1.hidden && b1.group === "", JSON.stringify(b1));
  assert.ok(b2.part === "Block" && b2.hidden, JSON.stringify(b2));
  assert.ok(pl.part === "Plaque é" && pl.group === "Sub", JSON.stringify(pl));
  // Each part lies in its own frame as the part would lie opened by itself: an Orient at the end lays the part on its
  // ground. The placement takes the move back, so each point of a part stands where SolidWorks places that point.
  const placeOf = (name) => page.evaluate(async (name) => {
    const fs = window.mill.asm.asm.parts.find((p) => p.name === name).doc.features;
    if (fs.at(-1)?.type !== "orient") return null;
    return (await window.mill.kernel.rebuild(fs, fs.length - 1))?.view?.[0] ?? null;
  }, name);
  const rotate = ([x, y, z, w], v) => {
    const cx = y * v[2] - z * v[1], cy = z * v[0] - x * v[2], cz = x * v[1] - y * v[0];
    return [v[0] + 2 * (w * cx + y * cz - z * cy), v[1] + 2 * (w * cy + z * cx - x * cz), v[2] + 2 * (w * cz + x * cy - y * cx)];
  };
  const turnAbout = (p, k, deg) => {
    const t = (deg * Math.PI) / 180, c = Math.cos(t), sn = Math.sin(t), n = Math.hypot(...k), u = k.map((v) => v / n);
    const kx = [u[1] * p[2] - u[2] * p[1], u[2] * p[0] - u[0] * p[2], u[0] * p[1] - u[1] * p[0]], kp = u[0] * p[0] + u[1] * p[1] + u[2] * p[2];
    return p.map((v, i) => v * c + kx[i] * sn + u[i] * kp * (1 - c));
  };
  const moved = (p, place) => (place ? place.turns.reduce((q, t) => turnAbout(q, t.axis, t.angle), p).map((v, i) => v + place.shift[i]) : p);
  const world = (inst, p) => rotate(inst.quat, p).map((v, i) => v + inst.pos[i]);
  const grounded = { Block: await placeOf("Block"), "Plaque é": await placeOf("Plaque é") };
  console.log(`laid on the ground: ${Object.entries(grounded).filter(([, g]) => g).map(([n]) => n).join(", ") || "none"}`);
  for (const [inst, pos, quat] of [[b1, [0, 0, 0], [0, 0, 0, 1]], [b2, [200, 0, 0], [0, 0, s, s]], [pl, [200, 0, 100], [0, 0, s, s]]])
    for (const p of [[0, 0, 0], [10, 0, 0], [0, 20, 0], [0, 0, 30]]) assert.ok(near(world(inst, moved(p, grounded[inst.part])), world({ pos, quat }, p)), `${inst.part} at ${p}: ${JSON.stringify(inst)}`);
  assert.match(seen.toast, /^Opened Top\.SLDASM: 3 placed parts from 2 part files, 2 as editable features\. Not found beside the assembly: Gone\.SLDPRT$/);
  assert.deepEqual(errors, []);
  console.log("SolidWorks assembly test passed");
} finally {
  // The new assembly is not saved to a file: Close answers the question on the way out.
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
  await app.close();
}
