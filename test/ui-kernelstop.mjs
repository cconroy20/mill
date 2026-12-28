// A geometry kernel that stops: the app says so, starts a new kernel, and the next change builds the part again.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url, results, desktop, makeStep, st, boot } from "./ui.mjs";

const step = makeStep("kernelstop-");
const height = () => st("s.result?.bbox ? +(s.result.bbox.max[2] - s.result.bbox.min[2]).toFixed(4) : null");
const doc = (d) => ({ format: "mill-part", version: 1, name: "block", units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 20, h: 10 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: d, op: "add" },
] });

// The kernel of the desktop app is a process, not a worker; electron-log.mjs and electron-model.mjs cover a process that stops.
if (desktop) { console.log("skipped: this test stops a web worker"); await browser.close(); await server.close(); process.exit(0); }

await boot();
await page.evaluate((d) => window.mill.setDocument(d), doc(10));
await page.waitForFunction(() => window.mill.state.result?.mesh, null, { timeout: 30000 }); await settle(300);

await step("a worker that stops is reported, and a new worker builds the next change", async () => {
  assert.equal(await height(), 10);
  const worker = page.workers().find((w) => /\/worker\.ts/.test(w.url()) && !/sldprt/.test(w.url()));
  assert.ok(worker, "the kernel worker is running");
  await worker.evaluate(() => setTimeout(() => { throw new Error("stopped by the test"); }, 0));
  await page.waitForFunction(() => /geometry kernel stopped/.test(document.getElementById("toast")?.textContent ?? ""), null, { timeout: 10000 });
  assert.match(await page.textContent("#toast"), /stopped by the test\. A new kernel is starting/);
  await page.evaluate((d) => window.mill.setDocument(d), doc(25));
  await page.waitForFunction(() => { const b = window.mill.state.result?.bbox; return b && Math.abs(b.max[2] - b.min[2] - 25) < 1e-6; }, null, { timeout: 60000 });
  assert.equal(await height(), 25);
  await shot("kernelstop-1-rebuilt");
});

// The error the test threw inside the worker is expected.
const left = errors.filter((e) => !/stopped by the test/.test(e));
console.log(results.join("\n"));
console.log(left.length ? "console errors:\n" + left.join("\n") : "no console errors");
await browser.close(); await server.close();
process.exit(results.some((r) => r.startsWith("FAIL")) || left.length ? 1 : 0);
