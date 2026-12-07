// Movies: an orbit of the camera around the part, and a section sweeping across the part along an axis. A movie is
// 4K; the test makes short, small movies (mill-movie-width in localStorage), MP4 where the browser can encode H.264
// or H.265, otherwise WebM, checks the files with ffprobe
// where ffmpeg is installed, and checks that the view is as before and that Stop leaves no file. In an assembly the
// movie frames the parts without a stray part far out, and the section draws the stencil passes of the copies at the
// plane only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await shot(`fail-movie-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const v = m.viewer; return ${expr}; })()`);
const hasFfmpeg = (() => { try { execFileSync("ffprobe", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mill-movie-"));
const probe = (file) => JSON.parse(execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=width,height,nb_read_frames,codec_name", "-of", "json", file], { encoding: "utf8" })).streams[0];
// The share of a frame that is not white (the part), from a frame taken out with ffmpeg.
const inked = async (file, which) => {
  const png = path.join(dir, `frame-${which}.png`);
  const args = which === "first" ? ["-i", file] : ["-sseof", "-0.2", "-i", file, "-update", "1"];
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args, "-frames:v", "1", png]);
  const b64 = fs.readFileSync(png).toString("base64");
  return page.evaluate(async (b64) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
    const x = c.getContext("2d"); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 235 || d[i + 1] < 235 || d[i + 2] < 235) n++;
    return n / (c.width * c.height);
  }, b64);
};
// The sections a movie sets, in order: setSection of the viewer is watched while the movie is made.
const watchSections = () => page.evaluate(() => {
  const v = window.mill.viewer; window.__sections = [];
  v.setSection = (sec) => { window.__sections.push(sec && { ...sec }); return Object.getPrototypeOf(v).setSection.call(v, sec); };
});
const sectionsSet = () => page.evaluate(() => { delete window.mill.viewer.setSection; return window.__sections.filter(Boolean); });
// The color of a pixel near the corner of the first frame.
const cornerColor = (file) => [...execFileSync("ffmpeg", ["-v", "error", "-i", file, "-frames:v", "1", "-vf", "crop=2:2:6:6", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]).subarray(0, 3)];
const openMovie = async () => { await page.click('[data-tool="Export"]'); await page.click('#menu >> text="Movie"'); await settle(200); };

await page.goto(url); await page.evaluate(() => { localStorage.clear(); localStorage.setItem("mill-movie-width", "480"); }); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
await page.evaluate((t) => window.mill.setDocument(JSON.parse(t)), fs.readFileSync(new URL("../public/default-part.mill", import.meta.url), "utf8"));
await settle(1200);

await step("the movie panel opens in the middle: orbit or section, the axis of a section, the length (no width: 4K)", async () => {
  await openMovie(); await settle(300);
  const mid = await page.evaluate(() => { const r = document.querySelector("#menu").getBoundingClientRect(); return [Math.abs(r.left + r.width / 2 - innerWidth / 2), Math.abs(r.top + r.height / 2 - innerHeight / 2)]; });
  assert.ok(mid[0] < 2 && mid[1] < 2, `in the middle: ${mid}`);
  assert.equal(await page.locator('#menu [data-key="movie-axis"]').count(), 0, "no axis for an orbit");
  assert.equal(await page.locator('#menu [data-key="movie-kind"] [data-v="explode"]').count(), 0, "a part has no exploded orbit");
  await page.click('#menu [data-key="movie-kind"] [data-v="section"]'); await settle(300);
  assert.equal(await page.locator('#menu [data-key="movie-axis"]').count(), 1);
  // The start of the sweep, named for the axis: Left or Right along X, Top or Bottom along Z.
  assert.deepEqual(await page.locator('#menu [data-key="movie-from"] button').allTextContents(), ["Left", "Right"]);
  assert.equal(await page.textContent('#menu [data-key="movie-from"] button.on'), "Right");
  await page.click('#menu [data-key="movie-axis"] [data-v="z"]'); await settle(200);
  assert.deepEqual(await page.locator('#menu [data-key="movie-from"] button').allTextContents(), ["Top", "Bottom"]);
  assert.equal(await page.textContent('#menu [data-key="movie-from"] button.on'), "Top");
  await page.click('#menu [data-key="movie-axis"] [data-v="x"]');
  assert.equal(await page.inputValue('#menu [data-key="movie-background"]'), "#ffffff", "white by default");
  const mid2 = await page.evaluate(() => { const r = document.querySelector("#menu").getBoundingClientRect(); return Math.abs(r.top + r.height / 2 - innerHeight / 2); });
  assert.ok(mid2 < 2, `still in the middle with the axis row: ${mid2}`);
  assert.equal(await page.locator('#menu [data-key="movie-width"]').count(), 0, "no width");
  assert.equal(await page.inputValue('#menu [data-key="movie-seconds"]'), "8");
  await shot("movie-1-panel");
  await page.click('#menu [data-key="movie-kind"] [data-v="orbit"]');
});

await step("an orbit: a movie of one turn, at the size asked, and the view as before", async () => {
  const view = () => st("(() => { const g = v.getView(); return [...g.dir, ...g.target, g.zoom].map((x) => +x.toFixed(9)); })()");
  const before = await view();
  await page.fill('#menu [data-key="movie-seconds"]', "1");
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.click('#menu [data-key="movie-save"]')]);
  const file = path.join(dir, dl.suggestedFilename());
  await dl.saveAs(file);
  assert.match(dl.suggestedFilename(), /^.+-orbit\.(webm|mp4)$/);
  if (hasFfmpeg) {
    const s = probe(file);
    assert.deepEqual([s.width, s.height, Number(s.nb_read_frames)], [480, 270, 30], JSON.stringify(s));
  } else assert.ok(fs.statSync(file).size > 1000);
  await settle(300);
  assert.deepEqual(await view(), before, "the view is back");
  assert.equal(await st("v.furniture.visible"), true, "the grid is back");
  assert.equal(await page.locator("#movieblock").count(), 0);
  assert.match(await page.textContent("#toast"), /-orbit\.(webm|mp4) saved at Downloads$/);
});

await step("a section along X: the plane sweeps from the whole part to the last slice", async () => {
  await openMovie();
  assert.equal(await page.inputValue('#menu [data-key="movie-seconds"]'), "1", "the choices are kept");
  await page.click('#menu [data-key="movie-kind"] [data-v="section"]');
  await page.click('#menu [data-key="movie-axis"] [data-v="x"]');
  await watchSections();
  // Whether the grid is in each frame. Turning the section on lights the scene again, which once brought the grid back.
  await page.evaluate(() => {
    const v = window.mill.viewer; window.__grid = [];
    v.beginMovie = (...a) => { const m = Object.getPrototypeOf(v).beginMovie.apply(v, a); const d = m.draw; m.draw = () => { d(); window.__grid.push(v.furniture.visible); }; return m; };
  });
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.click('#menu [data-key="movie-save"]')]);
  const file = path.join(dir, dl.suggestedFilename());
  await dl.saveAs(file);
  assert.match(dl.suggestedFilename(), /-section-x\.(webm|mp4)$/);
  const grid = await page.evaluate(() => { delete window.mill.viewer.beginMovie; return window.__grid; });
  assert.ok(grid.length >= 30 && grid.every((g) => !g), `no grid in a frame: ${grid.filter(Boolean).length} of ${grid.length} with the grid`);
  assert.equal(await page.evaluate(() => window.mill.viewer.furniture.visible), true, "the grid back in the view after the movie");
  // From the right: the plane keeps the left of the part and moves toward -X.
  const secs = await sectionsSet();
  assert.ok(secs.length >= 30 && secs.every((q) => q.axis === "x" && !q.flip), JSON.stringify(secs.slice(0, 2)));
  assert.ok(secs[0].offset > secs.at(-1).offset, `${secs[0].offset} -> ${secs.at(-1).offset}`);
  if (hasFfmpeg) {
    const first = await inked(file, "first");
    const last = await inked(file, "last");
    assert.ok(first > 0.05, `the whole part at the start: ${first}`);
    assert.ok(last < first * 0.5, `less of the part at the end: ${first} -> ${last}`);
  }
  assert.equal(await st("v.getSection()"), null, "no section left in the view");
});

await step("a section from the bottom on a colored background: the plane keeps the top and moves up; the frames are that color behind the part", async () => {
  await openMovie();
  await page.click('#menu [data-key="movie-kind"] [data-v="section"]');
  await page.click('#menu [data-key="movie-axis"] [data-v="z"]');
  await page.click('#menu [data-key="movie-from"] [data-v="low"]');
  await page.evaluate(() => { document.querySelector('#menu [data-key="movie-background"]').value = "#203a60"; });
  await watchSections();
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.click('#menu [data-key="movie-save"]')]);
  const file = path.join(dir, dl.suggestedFilename());
  await dl.saveAs(file);
  assert.match(dl.suggestedFilename(), /-section-z\.(webm|mp4)$/);
  const secs = await sectionsSet();
  assert.ok(secs.every((q) => q.axis === "z" && q.flip), JSON.stringify(secs.slice(0, 2)));
  assert.ok(secs[0].offset < secs.at(-1).offset, `${secs[0].offset} -> ${secs.at(-1).offset}`);
  if (hasFfmpeg) {
    const c = cornerColor(file);
    assert.ok(Math.abs(c[0] - 0x20) < 10 && Math.abs(c[1] - 0x3a) < 10 && Math.abs(c[2] - 0x60) < 10, `the background: ${c}`);
  }
  // The choices are kept for the next movie. The next steps go back to white, from the high end.
  await openMovie();
  assert.equal(await page.textContent('#menu [data-key="movie-from"] button.on'), "Bottom");
  assert.equal(await page.inputValue('#menu [data-key="movie-background"]'), "#203a60");
  await page.evaluate(() => {
    localStorage.setItem("mill-movie", JSON.stringify({ kind: "orbit", axis: "x", from: "high", background: "#ffffff", seconds: 1 }));
    document.getElementById("menu").hidden = true;
  });
});

await step("Reveal: from the right, the plane keeps the side the plane has passed; the part grows from a slice to the whole", async () => {
  await openMovie();
  await page.click('#menu [data-key="movie-kind"] [data-v="section"]');
  assert.equal(await page.textContent('#menu [data-key="movie-sweep"] button.on'), "Remove", "Remove by default");
  await page.click('#menu [data-key="movie-sweep"] [data-v="reveal"]');
  await watchSections();
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.click('#menu [data-key="movie-save"]')]);
  const file = path.join(dir, dl.suggestedFilename());
  await dl.saveAs(file);
  const secs = await sectionsSet();
  assert.ok(secs.every((q) => q.axis === "x" && q.flip), JSON.stringify(secs.slice(0, 2)));
  assert.ok(secs[0].offset > secs.at(-1).offset, `${secs[0].offset} -> ${secs.at(-1).offset}`);
  if (hasFfmpeg) {
    const first = await inked(file, "first");
    const last = await inked(file, "last");
    assert.ok(first < last * 0.5 && last > 0.05, `a slice at the start, the whole part at the end: ${first} -> ${last}`);
  }
  await page.evaluate(() => localStorage.setItem("mill-movie", JSON.stringify({ kind: "orbit", axis: "x", from: "high", sweep: "remove", background: "#ffffff", seconds: 1 })));
});

await step("Stop ends the movie with no file", async () => {
  await openMovie();
  await page.fill('#menu [data-key="movie-seconds"]', "20");
  let downloaded = false;
  page.once("download", () => (downloaded = true));
  await page.click('#menu [data-key="movie-save"]');
  await page.waitForSelector('#movieblock [data-key="movie-stop"]', { timeout: 30000 });
  await page.waitForFunction(() => /^Frame [3-9]/.test(document.querySelector('#movieblock [data-key="movie-progress"]')?.textContent ?? ""), null, { timeout: 60000 });
  await page.click('#movieblock [data-key="movie-stop"]');
  await page.waitForFunction(() => !document.getElementById("movieblock"), null, { timeout: 30000 });
  await settle(300);
  assert.equal(await page.textContent("#toast"), "The movie was stopped");
  assert.equal(downloaded, false);
  assert.equal(await st("v.furniture.visible"), true);
});

await step("an assembly: the movie frames the parts without a stray part far out; the section counts the copies at the plane only", async () => {
  // A plate under a grid of 12 by 10 posts (one batch), and one more post 2 m away.
  const XY = { kind: "base", name: "XY" };
  const block = (name, w, d, hgt) => ({ format: "mill-part", version: 1, name, units: "mm", features: [
    { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w, h: d }] },
    { id: "e", type: "extrude", name: "e", sketch: "s", distance: hgt, op: "add" },
  ] });
  const Q = [0, 0, 0, 1];
  const posts = [];
  for (let i = 0; i < 12; i++) for (let j = 0; j < 10; j++) posts.push({ id: `p${i}_${j}`, part: "pB", name: `Post:${posts.length + 1}`, pos: [5 + 20 * i, 5 + 20 * j, 5], quat: Q });
  const rig = { format: "mill-assembly", version: 1, name: "grid", units: "mm",
    parts: [{ id: "pA", name: "Plate", doc: block("Plate", 250, 210, 5) }, { id: "pB", name: "Post", doc: block("Post", 6, 6, 20) }],
    instances: [{ id: "a", part: "pA", name: "Plate:1", pos: [110, 95, 0], quat: Q, fixed: true }, ...posts, { id: "far", part: "pB", name: "Post:far", pos: [2000, 95, 5], quat: Q }] };
  await page.evaluate(() => localStorage.setItem("mill-batch-from", "4"));
  await page.evaluate((text) => window.mill.runCommand("open-document", { name: "grid.millasm", text, path: null }), JSON.stringify(rig));
  await page.waitForFunction(() => window.mill.asm.active && window.mill.viewer.placed.size === 122, null, { timeout: 60000 });
  await settle(800);
  const framed = await st("(() => { const b = v.framingBox(); return [b.min.x, b.max.x]; })()");
  assert.ok(framed[0] < -10 && framed[1] > 220 && framed[1] < 300, `the grid and the plate, not the far post: ${framed}`);
  // A section across the grid at x = 100: the posts at x = 105 (ten of them) cross the plane, and only those are
  // drawn in the stencil passes.
  await page.evaluate(() => window.mill.viewer.setSection({ axis: "x", offset: 100, flip: false })); await settle(400);
  assert.deepEqual(await st("(() => { v.renderNow(); const b = v.placed.get('p0_0').batch; return [b.stencils.length, b.stencils[0].count, b.stencils[0].visible]; })()"), [2, 10, true]);
  // Just past the last column (x = 225, a sphere of 10.9 mm around each post): no post crosses.
  await page.evaluate(() => window.mill.viewer.setSection({ axis: "x", offset: 237, flip: false })); await settle(400);
  assert.deepEqual(await st("(() => { v.renderNow(); const b = v.placed.get('p0_0').batch; return [b.stencils[0].count, b.stencils[0].visible]; })()"), [0, false]);
  await page.evaluate(() => window.mill.viewer.setSection(null)); await settle(300);
  // A section movie of the assembly sweeps the grid, not the empty space out to the far post.
  await openMovie();
  await page.click('#menu [data-key="movie-kind"] [data-v="section"]');
  await page.click('#menu [data-key="movie-axis"] [data-v="x"]');
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.click('#menu [data-key="movie-save"]')]);
  const file = path.join(dir, dl.suggestedFilename());
  await dl.saveAs(file);
  assert.match(dl.suggestedFilename(), /^grid-section-x\.(webm|mp4)$/);
  if (hasFfmpeg) {
    const first = await inked(file, "first");
    const last = await inked(file, "last");
    assert.ok(first > 0.05 && last < first * 0.5, `the grid at the start, a slice at the end: ${first} -> ${last}`);
  }
  assert.equal(await st("v.getSection()"), null);
});

await step("an exploded orbit of an assembly: the parts go apart while the camera turns, and back together; the view of the window is as before", async () => {
  // The grid of the step before. The movie sets the exploded view through the assembly, watched here.
  await page.evaluate(() => {
    const a = window.mill.asm;
    window.__apart = [];
    a.setExplode = (x) => { window.__apart.push(x); return Object.getPrototypeOf(a).setExplode.call(a, x); };
  });
  await openMovie();
  assert.deepEqual(await page.locator('#menu [data-key="movie-kind"] button').allTextContents(), ["Orbit", "Orbit + Explode", "Section"]);
  await page.click('#menu [data-key="movie-kind"] [data-v="explode"]'); await settle(200);
  assert.equal(await page.inputValue('#menu [data-key="movie-explode"]'), "60", "60% apart by default");
  await page.$eval('#menu [data-key="movie-explode"]', (el) => { el.value = "80"; el.dispatchEvent(new Event("input")); });
  await page.fill('#menu [data-key="movie-seconds"]', "2");
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.click('#menu [data-key="movie-save"]')]);
  const file = path.join(dir, dl.suggestedFilename());
  await dl.saveAs(file);
  assert.match(dl.suggestedFilename(), /^grid-orbit-explode\.(webm|mp4)$/);
  const apart = await page.evaluate(() => { delete window.mill.asm.setExplode; return window.__apart; });
  // Framed at 0.8 apart; then 60 frames: together at the first, 0.8 halfway round, nearly together at the last; then
  // the setting of the window again (0).
  assert.equal(apart.length, 1 + 60 + 1, `${apart.length} settings`);
  assert.equal(apart[0], 0.8);
  assert.equal(apart[1], 0);
  assert.ok(Math.abs(apart[1 + 30] - 0.8) < 1e-9, `halfway: ${apart[31]}`);
  assert.ok(apart[60] < 0.01, `the last frame: ${apart[60]}`);
  assert.equal(apart.at(-1), 0);
  assert.equal(await st("window.mill.asm.explode"), 0);
  assert.deepEqual(await st("v.placedPosition('p0_0')"), [5, 5, 5], "the posts back in their places");
  if (hasFfmpeg) assert.equal(probe(file).nb_read_frames, "60");
  // The next movie panel opens on the exploded orbit, at 80%.
  await openMovie();
  assert.equal(await page.textContent('#menu [data-key="movie-kind"] button.on'), "Orbit + Explode");
  assert.equal(await page.inputValue('#menu [data-key="movie-explode"]'), "80");
  await page.keyboard.press("Escape");
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(results.join("\n"));
console.log(errors.length ? `console errors:\n${errors.join("\n")}` : "console errors: none");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
