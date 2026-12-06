// Windows: gathers the libraries the native kernel add-on needs into native/stage/dlls. The packaging step puts
// those files beside the add-on in the app, which is where Windows looks first for the libraries of a module.
// Usage: node scripts/bundle-kernel-win.mjs <folder with the OpenCASCADE DLLs>
import fs from "node:fs";
import path from "node:path";

const from = process.argv[2];
const stage = "native/stage/dlls";
if (!from || !fs.existsSync(from)) throw new Error(`no folder of libraries at ${from}`);
fs.rmSync("native/stage", { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
// The import table of a Windows module names the libraries the module loads: read the names from the file itself.
const imports = (file) => {
  const text = fs.readFileSync(file).toString("latin1");
  return [...new Set([...text.matchAll(/[A-Za-z0-9_.+-]+\.dll/gi)].map((m) => m[0].toLowerCase()))];
};
const have = new Map(fs.readdirSync(from).filter((f) => /\.dll$/i.test(f)).map((f) => [f.toLowerCase(), f]));
const seen = new Set();
let todo = imports("native/build/millkernel.node");
while (todo.length) {
  const next = [];
  for (const name of todo) {
    if (seen.has(name) || !have.has(name)) continue; // a library not in the folder belongs to Windows
    seen.add(name);
    const src = path.join(from, have.get(name));
    fs.copyFileSync(src, path.join(stage, have.get(name)));
    next.push(...imports(src));
  }
  todo = next;
}
const size = [...seen].reduce((a, n) => a + fs.statSync(path.join(stage, have.get(n))).size, 0);
console.log(`kernel libraries staged: ${seen.size} files, ${(size / 1e6).toFixed(0)} MB`);
if (!seen.size) throw new Error("no library of the kernel was found");
