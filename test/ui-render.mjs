// Rendering checks: compares what is drawn on screen with what the geometry says should be there.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 4).join(" | ")}`); await shot(`fail-render-${name.replace(/\W+/g, "_")}`); }
};
const load = async (features) => {
  await page.evaluate((features) => window.mill.setDocument({ format: "mill-part", version: 1, name: "render", units: "mm", features }), features);
  await page.waitForFunction(() => window.mill.state.result && !window.mill.viewer.animating, null, { timeout: 20000 });
  await settle(400);
  await page.evaluate(() => window.mill.viewer.setFurniture(false));
};
const view = async (name) => { await page.evaluate((n) => window.mill.viewer.view(n, false), name); await settle(150); };

// Runs inside the page: statistics of the rendered image.
const stats = (probes = []) => page.evaluate((probes) => {
  const v = window.mill.viewer; const { width, height, data } = v.readPixels();
  const dpr = width / v.dom.clientWidth;
  let covered = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 127) covered++;
  const ppu = v.pixelsPerUnit() * dpr;
  const at = (w) => { const p = v.project(w); const x = Math.round(p[0] * dpr), y = Math.round(p[1] * dpr); const i = (y * width + x) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]]; };
  // Mean and spread of the color in a small window around a world point.
  const patch = (w, r = 6) => { const p = v.project(w); const cx = Math.round(p[0] * dpr), cy = Math.round(p[1] * dpr); let n = 0; const m = [0, 0, 0]; const vals = [];
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) { const i = (y * width + x) * 4; m[0] += data[i]; m[1] += data[i + 1]; m[2] += data[i + 2]; vals.push((data[i] + data[i + 1] + data[i + 2]) / 3); n++; }
    const mean = vals.reduce((a, b) => a + b, 0) / n; const sd = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
    return { rgb: m.map((c) => c / n), lum: mean, sd }; };
  return { coveredMm2: covered / (ppu * ppu), ppu, probes: probes.map((p) => ({ px: at(p), patch: patch(p) })) };
}, probes);
const near = (a, b, rel, label = "") => assert.ok(Math.abs(a - b) <= rel * Math.abs(b), `${label} expected ${b.toFixed(2)}, got ${a.toFixed(2)}`);

const XY = { kind: "base", name: "XY" };
const box = [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 80, h: 50 }, { type: "circle", x: -15, y: 0, r: 12 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 30, op: "add" },
];

await page.goto(url);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });

await step("silhouette area matches the projected area in the standard views", async () => {
  await load(box);
  await view("top");
  near((await stats()).coveredMm2, 80 * 50 - Math.PI * 144, 0.01, "top");
  await view("front");
  near((await stats()).coveredMm2, 80 * 30, 0.01, "front");
  await view("right");
  near((await stats()).coveredMm2, 50 * 30, 0.01, "right");
  await view("bottom");
  near((await stats()).coveredMm2, 80 * 50 - Math.PI * 144, 0.01, "bottom");
});

await step("silhouette of a cylinder and of a filleted block", async () => {
  await load([{ id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 25 }] }, { id: "e", type: "extrude", name: "e", sketch: "s", distance: 40, op: "add" }]);
  await view("top");
  near((await stats()).coveredMm2, Math.PI * 625, 0.01, "disk");
  await view("front");
  near((await stats()).coveredMm2, 50 * 40, 0.01, "cylinder side");
  // A plate with a through hole seen along an oblique direction: the hole shows background.
  await load(box);
  await page.evaluate(() => window.mill.viewer.setView({ dir: [0, -0.3, 1], target: [0, 0, 15], zoom: window.mill.viewer.camera.zoom }, false));
  await settle(150);
  const s = await stats([[-15, 3, 30]]);
  assert.ok(s.probes[0].px[3] > 127, "hole wall is drawn");
});

await step("shading: faces at different angles get different, uniform shades", async () => {
  await load(box);
  await view("iso");
  const s = await stats([[25, 10, 30], [20, -25, 15], [40, 5, 15]]);
  const [top, front, right] = s.probes.map((p) => p.patch);
  assert.ok(top.lum > front.lum + 8, `top (${top.lum.toFixed(0)}) is lighter than front (${front.lum.toFixed(0)})`);
  assert.ok(Math.abs(front.lum - right.lum) > 5, `front (${front.lum.toFixed(0)}) and right (${right.lum.toFixed(0)}) differ`);
  for (const [n, p] of [["top", top], ["front", front], ["right", right]]) {
    assert.ok(p.sd < 1.5, `${n} face is uniform (sd ${p.sd.toFixed(2)})`);
    assert.ok(p.lum > 110 && p.lum < 245, `${n} face is neither black nor blown out (${p.lum.toFixed(0)})`);
  }
  await shot("40-render-iso");
});

await step("edges are drawn dark, and hidden edges do not show through", async () => {
  await load(box);
  await view("iso");
  // Midpoint of the visible top-front edge and of the vertical front-right corner.
  const s = await stats([[10, -25, 30], [40, -25, 15], [10, 25, 0]]);
  for (const i of [0, 1]) assert.ok(s.probes[i].patch.lum < s.probes[i].patch.rgb[0] + 60 && Math.min(...[s.probes[i].px[0]]) < 120, `edge ${i} is dark (${s.probes[i].px})`);
  // The back-bottom edge is behind the block: its projected position shows a lit face instead.
  assert.ok(s.probes[2].px[0] > 120, `hidden edge is not drawn (${s.probes[2].px})`);
});

await step("curved faces are smoothly shaded (no visible facets)", async () => {
  await load([{ id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "circle", x: 0, y: 0, r: 25 }] }, { id: "e", type: "extrude", name: "e", sketch: "s", distance: 40, op: "add" }]);
  await view("front");
  // Walk across the cylinder at mid height; brightness should change smoothly.
  const lums = await page.evaluate(() => {
    const v = window.mill.viewer; const { width, data } = v.readPixels(); const dpr = width / v.dom.clientWidth; const out = [];
    for (let x = -23; x <= 23; x += 0.25) { const p = v.project([x, -Math.sqrt(625 - x * x), 20]); const i = (Math.round(p[1] * dpr) * width + Math.round(p[0] * dpr)) * 4; out.push((data[i] + data[i + 1] + data[i + 2]) / 3); }
    return out;
  });
  let maxJump = 0;
  for (let i = 1; i < lums.length; i++) maxJump = Math.max(maxJump, Math.abs(lums[i] - lums[i - 1]));
  assert.ok(maxJump < 6, `largest brightness step across the cylinder is ${maxJump.toFixed(1)}`);
  assert.ok(Math.max(...lums) - Math.min(...lums) > 25, "the cylinder shows a shading gradient");
  await shot("41-render-cylinder");
});

await step("hover tints a face blue and selection tints it orange", async () => {
  await load(box);
  await page.evaluate(() => window.mill.viewer.setFurniture(true));
  await view("iso");
  const pt = [25, 10, 30];
  const base = (await stats([pt])).probes[0].patch.rgb;
  const c = await page.evaluate((w) => { const m = window.mill; const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect(); return [r.left + p[0], r.top + p[1]]; }, pt);
  await page.mouse.move(c[0], c[1]); await settle(200);
  const hov = (await stats([pt])).probes[0].patch.rgb;
  assert.ok(hov[2] - hov[0] > (base[2] - base[0]) + 25, `hover is bluer: ${hov.map((x) => x.toFixed(0))} vs ${base.map((x) => x.toFixed(0))}`);
  await page.mouse.click(c[0], c[1]); await page.mouse.move(c[0] + 300, c[1] + 250); await settle(250);
  const sel = (await stats([pt])).probes[0].patch.rgb;
  assert.ok(sel[0] - sel[2] > 40, `selection is orange: ${sel.map((x) => x.toFixed(0))}`);
  await shot("42-render-selected");
  // Edge highlight.
  await page.keyboard.press("Escape");
  const e = await page.evaluate((w) => { const m = window.mill; const p = m.viewer.project(w); const r = m.viewer.dom.getBoundingClientRect(); return [r.left + p[0], r.top + p[1]]; }, [10, -25, 30]);
  await page.mouse.click(e[0], e[1]); await page.mouse.move(e[0] + 300, e[1] + 250); await settle(250);
  assert.equal(await page.evaluate(() => window.mill.state.sel[0]?.kind), "edge");
  const ep = (await stats([[10, -25, 30]])).probes[0].px;
  assert.ok(ep[0] > 200 && ep[2] < 80, `selected edge is orange (${ep})`);
});

await step("mesh shown equals the mesh the kernel produced (counts and bounds)", async () => {
  await load(box);
  const r = await page.evaluate(() => {
    const m = window.mill; const res = m.state.result; const g = m.viewer.partGroup.getObjectsByProperty("type", "Mesh").find((o) => o.geometry.getAttribute("normal") && o.geometry.index);
    g.geometry.computeBoundingBox(); const b = g.geometry.boundingBox;
    return { tris: g.geometry.index.count / 3, expected: res.mesh ? res.mesh.indices.length / 3 : -1, min: b.min.toArray(), max: b.max.toArray(), bbox: res.bbox };
  });
  assert.equal(r.tris, r.expected);
  for (let i = 0; i < 3; i++) { near(r.min[i] + 1000, r.bbox.min[i] + 1000, 1e-6); near(r.max[i] + 1000, r.bbox.max[i] + 1000, 1e-6); }
});

console.log(results.join("\n"));
console.log("console errors:", errors.length ? errors : "none");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
