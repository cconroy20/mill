// Runs one step of the build on GitHub and, if the step fails, reports the end of its output as an error
// annotation, which can be read without signing in. Usage: node scripts/ci-run.mjs "name of the step" command...
import { spawn } from "node:child_process";

const [name, ...cmd] = process.argv.slice(2);
const chunks = [];
const child = spawn(cmd.join(" "), { shell: true, stdio: ["inherit", "pipe", "pipe"] });
for (const stream of [child.stdout, child.stderr]) {
  stream.on("data", (d) => {
    process.stdout.write(d);
    chunks.push(String(d));
  });
}
child.on("close", (status, signal) => {
  const code = status ?? `signal ${signal}`;
  if (code) {
    // The last lines of the output, with the characters a workflow command cannot hold written as codes.
    const tail = chunks.join("").replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/).filter((l) => l.trim()).slice(-45).join("\n").slice(-6000);
    const esc = (t) => t.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
    console.log(`::error title=${name} failed (exit ${code})::${esc(tail)}`);
  }
  process.exit(status ?? 1);
});
