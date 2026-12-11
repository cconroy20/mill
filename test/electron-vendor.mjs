// Desktop app: Add Part > By part number. A local server stands in for the vendor's site (MILL_VENDOR_BASE): the
// part's page opens in a window of its own, a click there downloads a zip file with the STEP file inside, the window
// closes, and the solids of the STEP file come into the assembly. The files stay in the downloads folder.
// Run: node test/electron-vendor.mjs [path to the app]
import { _electron as electron } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
// The app runs out of sight (no window in view, no Dock icon); MILL_SHOW=1 shows it.
if (!process.env.MILL_SHOW) process.env.MILL_HIDDEN = "1";

const appPath = process.argv[2];
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mill-vendor-profile-"));
const downloads = fs.mkdtempSync(path.join(os.tmpdir(), "mill-vendor-dl-"));

// A zip file with one deflated entry (the reader does not check the CRC).
function zipOf(name, data) {
  const body = zlib.deflateRawSync(data);
  const n = Buffer.from(name);
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(body.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(body.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(0, 42);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + body.length, 16);
  return Buffer.concat([lh, n, body, ch, n, end]);
}
const zip = zipOf("TR2/blocks.step", fs.readFileSync("test/fixtures/blocks.step"));
const seen = [];
const server = http.createServer((req, res) => {
  seen.push(req.url);
  if (req.url === "/thorlabs/TR2") {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><title>TR2 post</title><h1>TR2</h1><a id="dl" href="/files/TR2-Step.zip">STEP</a>`);
  } else if (req.url === "/files/TR2-Step.zip") {
    res.writeHead(200, { "content-type": "application/zip", "content-disposition": "attachment; filename=TR2-Step.zip", "content-length": zip.length });
    res.end(zip);
  } else {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const env = { ...process.env, MILL_VENDOR_BASE: base, MILL_VENDOR_DOWNLOADS: downloads };
const args = [`--user-data-dir=${profile}`, ...(process.platform === "linux" ? ["--no-sandbox"] : [])];
const app = await electron.launch(appPath ? { executablePath: appPath, args, env } : { args: [".", ...args], env });
const page = await app.firstWindow();
const errors = [];
page.on("console", (m) => { if (m.type() === "error" && !/WebGL context/.test(m.text())) errors.push(m.text()); });
page.on("pageerror", (e) => errors.push("PAGEERROR " + e.message));
const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 5).join(" | ")}`); await page.screenshot({ path: `test/shots/fail-electron-vendor-${name.replace(/\W+/g, "_")}.png` }); }
};

await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 120000 });
const XY = { kind: "base", name: "XY" };
const plate = { format: "mill-part", version: 1, name: "Plate", units: "mm", features: [
  { id: "s", type: "sketch", name: "s", plane: XY, profiles: [{ type: "rect", x: 0, y: 0, w: 60, h: 40 }] },
  { id: "e", type: "extrude", name: "e", sketch: "s", distance: 5, op: "add" }] };
const rig = { format: "mill-assembly", version: 1, name: "rig", units: "mm", parts: [{ id: "pP", name: "Plate", doc: plate }],
  instances: [{ id: "a", part: "pP", name: "Plate:1", pos: [0, 0, 0], quat: [0, 0, 0, 1] }] };
await page.evaluate((text) => window.mill.runCommand("open-document", { name: "rig.millasm", text, path: null }), JSON.stringify(rig));
await page.waitForFunction(() => window.mill.asm.active && window.mill.viewer.placed.size === 1, null, { timeout: 60000 });
await page.waitForTimeout(400);

let vendorWin;
await step("Add Part > By part number, Thorlabs TR2, opens the part's page in a window of its own", async () => {
  await page.click('#tools [data-tool="Add Part"]');
  await page.click('#menu button:has-text("By part number")');
  await page.selectOption('#menu select[data-key="vendor"]', "thorlabs");
  await page.fill('#menu input[data-key="part-number"]', "TR2");
  [vendorWin] = await Promise.all([app.waitForEvent("window"), page.click('#menu [data-key="vendor-open"]')]);
  await vendorWin.waitForSelector("#dl");
  assert.equal(await vendorWin.textContent("h1"), "TR2");
  assert.ok(seen.includes("/thorlabs/TR2"));
});

await step("the STEP file downloaded there comes into the assembly, and the window closes", async () => {
  await vendorWin.click("#dl");
  await page.waitForFunction(() => window.mill.asm.asm.instances.length === 4, null, { timeout: 60000 });
  assert.equal(app.windows().length, 1, "the vendor window is closed");
  assert.ok(fs.existsSync(path.join(downloads, "TR2-Step.zip")));
  assert.ok(fs.existsSync(path.join(downloads, "blocks.step")));
  await page.waitForTimeout(500);
  await page.screenshot({ path: "test/shots/electron-vendor-1.png" });
});

await step("a second request after the first one is answered again", async () => {
  await page.click('#tools [data-tool="Add Part"]');
  await page.click('#menu button:has-text("By part number")');
  assert.equal(await page.inputValue('#menu select[data-key="vendor"]'), "thorlabs", "the vendor is remembered");
  await page.fill('#menu input[data-key="part-number"]', "TR2");
  const [w] = await Promise.all([app.waitForEvent("window"), page.click('#menu [data-key="vendor-open"]')]);
  await w.waitForSelector("#dl");
  await w.close();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.mill.asm.asm.instances.length), 4, "closing the window adds nothing");
});

console.log(results.join("\n"));
console.log(errors.length ? "console errors:\n" + errors.join("\n") : "no console errors");
// The assembly has changes: the question about them on closing is answered Close.
await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; });
await app.close();
server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || errors.length ? 1 : 0);
