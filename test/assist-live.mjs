// Live check of the Claude box logic: real requests through the Claude Code command, built by the real engine.
// Usage: node --experimental-strip-types test/assist-live.mjs   (needs Claude Code signed in; uses the subscription)
import { spawn } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { initKernel } from "./setup.ts";
import { Engine } from "../src/engine.ts";
import { runAssist } from "../src/assist.ts";

function findClaude() {
  const ext = join(homedir(), ".vscode", "extensions");
  const dirs = existsSync(ext) ? readdirSync(ext).filter((d) => d.startsWith("anthropic.claude-code-")).sort() : [];
  for (const d of dirs.reverse()) { const p = join(ext, d, "resources", "native-binary", "claude"); if (existsSync(p)) return p; }
  return "claude";
}
const bin = findClaude();
const ask = (system, prompt) => new Promise((resolve, reject) => {
  const env = { ...process.env }; delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
  const p = spawn(bin, ["-p", "--output-format", "json", "--system-prompt", system, "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence"], { env });
  let out = ""; let err = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
  p.on("close", () => { try { const j = JSON.parse(out); j.is_error ? reject(new Error(j.result)) : resolve(j.result); } catch { reject(new Error(err || out.slice(0, 300))); } });
  p.stdin.end(prompt);
});

await initKernel();
const eng = new Engine();
const build = async (features) => eng.rebuild(features);
let doc = { format: "mill-part", version: 1, name: "Untitled", units: "mm", features: [] };
const requests = process.argv.slice(2).length ? process.argv.slice(2) : [
  "start with a 2 inch cube with chamfered edges",
  "add a 10 mm hole through the middle from the top, and make the chamfers 3 mm",
  "shell it to 3 mm walls, open at the bottom",
];
let fail = 0;
for (const req of requests) {
  const t = Date.now();
  const r = await runAssist(req, doc, { ask, build, status: (s) => console.log("   ", s) });
  console.log(`${r.ok ? "ok  " : "FAIL"} [${r.rounds} round(s), ${((Date.now() - t) / 1000).toFixed(1)} s] ${req}\n     ${r.note}`);
  if (!r.ok) { fail++; continue; }
  doc = r.doc;
  const b = eng.rebuild(doc.features);
  const s = b.bbox.max.map((v, i) => +(v - b.bbox.min[i]).toFixed(2));
  console.log(`     material ${JSON.stringify(doc.material ?? null)}; units ${doc.units}; features: ${doc.features.map((f) => f.type).join(", ")}; size ${s.join(" x ")}; volume ${b.volume.toFixed(1)}; faces ${b.faces.length}`);
}
process.exit(fail ? 1 : 0);
