// A geometry kernel that stops: the app says so, starts a new kernel, and the next change builds the part again.
import assert from "node:assert/strict";
import { page, shot, settle, errors, browser, server, url } from "./ui.mjs";

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" | ")}`); await shot(`fail-kernelstop-${name.replace(/\W+/g, "_")}`); }
};
const st = (expr) => page.evaluate(`(() => { const m = window.mill; const s = m.state; return ${expr}; })()`);
const height = () => st("s.result?.bbox ? +(s.result.bbox.max[2] - s.result.bbox.min[2]).toFixed(4) : null");
const doc = (d) => ({ format: "mill-part", version: 1, name: "block", units: "mm", features: [
  { id: "s", type: "sketch", name: "Profile 1", plane: { kind: "base", name: "XY" }, profiles: [{ type: "rect", x: 0, y: 0, w: 20, h: 10 }] },
  { id: "e", type: "extrude", name: "Extrude 1", sketch: "s", distance: d, op: "add" },
] });

await page.goto(url); await page.evaluate(() => localStorage.clear()); await page.reload();
await page.waitForFunction(() => window.mill?.state.ready, null, { timeout: 60000 });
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
