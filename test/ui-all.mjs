// Runs the browser tests (test/ui-*.mjs), at most two at a time, and keeps going after a failure.
// Usage: node test/ui-all.mjs [name ...]   (a name is a substring of the file name, e.g. "flow" or "ui-mates")
// Environment: UI_JOBS sets the number of parallel runs (default 2).
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const root = dirname(dir);
const all = readdirSync(dir).filter((f) => /^ui-.+\.mjs$/.test(f) && f !== "ui-all.mjs").sort();
const names = process.argv.slice(2);
const files = names.length ? all.filter((f) => names.some((n) => f === n || f === n + ".mjs" || f.includes(n))) : all;
if (!files.length) { console.error(`no test matches: ${names.join(" ")}`); process.exit(2); }
const jobs = Math.max(1, Number(process.env.UI_JOBS) || 2);

const results = [];
const run = (f) => new Promise((resolve) => {
  const t0 = Date.now();
  const p = spawn(process.execPath, [join("test", f)], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => { out += d; });
  p.on("error", (e) => { out += String(e); });
  p.on("close", (code, signal) => {
    const secs = Math.round((Date.now() - t0) / 1000);
    const fails = out.split("\n").filter((l) => /^\s*FAIL\b/.test(l));
    const ok = code === 0 && !fails.length;
    results.push({ f, ok, code, signal, secs, fails });
    console.log(`${ok ? "PASS" : "FAIL"} ${f} (${secs}s)`);
    if (!ok) {
      for (const l of fails) console.log(`     ${l.trim()}`);
      if (!fails.length) console.log(out.split("\n").slice(-12).map((l) => "     " + l).join("\n"));
    }
    resolve();
  });
});

const queue = [...files];
await Promise.all(Array.from({ length: Math.min(jobs, files.length) }, async () => {
  while (queue.length) await run(queue.shift());
}));

results.sort((a, b) => a.f.localeCompare(b.f));
console.log("\nSummary");
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.f}${r.ok ? "" : ` (exit ${r.code ?? r.signal})`}`);
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length} passed, ${bad.length} failed of ${results.length}`);
process.exit(bad.length ? 1 : 0);
