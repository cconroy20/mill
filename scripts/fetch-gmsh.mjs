// Fetches gmsh (https://gmsh.info, GPL-2.0-or-later with exceptions for linking), the mesh generator of the analysis
// (src/gmsh.ts), for the desktop app. One fixed version comes from the builds that the authors of gmsh publish, each
// archive checked against a fixed SHA-256. The program and the library it loads go to native/gmsh in the layout the
// program expects (bin/ and lib/; on Windows the library sits beside the program), with the license and the credits of
// gmsh. The packaging step puts the folder in the app as resources/gmsh. A folder that already holds this version is kept.
// Usage: node scripts/fetch-gmsh.mjs [mac-arm64 | linux-x64 | windows-x64] [--ci]
// With --ci, the path of the program goes to MILL_GMSH for the later steps of the build on GitHub (the tests through gmsh).
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const VERSION = "4.15.2";
const BUILDS = {
  "mac-arm64": {
    url: `https://gmsh.info/bin/MacOSX/gmsh-${VERSION}-MacOSARM-sdk.tgz`,
    sha256: "2ebbc7c241a1681fc21e1bd32fe7f6637449bf407dbd642cf4f8751d56d46b25",
    // The program finds the library as @rpath/libgmsh.4.15.dylib, with @executable_path/../lib among its paths.
    files: { "bin/gmsh": "bin/gmsh", [`lib/libgmsh.${VERSION}.dylib`]: "lib/libgmsh.4.15.dylib" },
  },
  "linux-x64": {
    // The build without a window (nox): it loads no X or OpenGL library.
    url: `https://gmsh.info/bin/Linux/gmsh-${VERSION}-nox-Linux64-sdk.tgz`,
    sha256: "2f81d19efb0dd94426bdab010131da59b7dac1939a3073890dc32c86ecbaa8db",
    // The program finds the library as libgmsh.so.4.15, with $ORIGIN/../lib among its paths.
    files: { "bin/gmsh": "bin/gmsh", [`lib/libgmsh.so.${VERSION}`]: "lib/libgmsh.so.4.15" },
  },
  "windows-x64": {
    url: `https://gmsh.info/bin/Windows/gmsh-${VERSION}-Windows64-sdk.zip`,
    sha256: "7513cc7096e0492af88eab8c217f313ee4fb6155a3155723042e2547f55845e8",
    // Windows looks for the library of a program first in the program's own folder.
    files: { "bin/gmsh.exe": "bin/gmsh.exe", "lib/gmsh-4.15.dll": "bin/gmsh-4.15.dll" },
  },
};
// The runtime libraries the Linux program loads besides the C library (OpenMP, C++, zlib), copied beside the gmsh library
// so that the program also runs where these are not installed.
const LINUX_RUNTIME = ["libgomp.so.1", "libstdc++.so.6", "libgcc_s.so.1", "libz.so.1"];
const DOCS = { "share/doc/gmsh/LICENSE.txt": "LICENSE.txt", "share/doc/gmsh/CREDITS.txt": "CREDITS.txt" };

const args = process.argv.slice(2);
const ci = args.includes("--ci");
const here = process.platform === "darwin" ? "mac-arm64" : process.platform === "win32" ? "windows-x64" : "linux-x64";
const target = args.find((a) => !a.startsWith("--")) ?? here;
const build = BUILDS[target];
if (!build) throw new Error(`no gmsh build for ${target}: one of ${Object.keys(BUILDS).join(", ")}`);

const out = path.resolve("native/gmsh");
const work = path.resolve("native/gmsh.part");
const stamp = `${VERSION} ${target}`;
const exe = path.join(out, target === "windows-x64" ? "bin/gmsh.exe" : "bin/gmsh");

if (fs.existsSync(path.join(out, "VERSION")) && fs.readFileSync(path.join(out, "VERSION"), "utf8").trim() === stamp && fs.existsSync(exe)) {
  console.log(`gmsh ${stamp} is already in native/gmsh`);
} else {
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const archive = path.join(work, path.basename(build.url));
  console.log(`fetching ${build.url}`);
  const res = await fetch(build.url);
  if (!res.ok) throw new Error(`gmsh download failed: HTTP ${res.status} for ${build.url}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const sum = createHash("sha256").update(bytes).digest("hex");
  if (sum !== build.sha256) throw new Error(`the gmsh archive has SHA-256 ${sum}, not the expected ${build.sha256}`);
  fs.writeFileSync(archive, bytes);

  // Only the files the app needs leave the archive. The tar of Windows (bsdtar) also reads zip archives; the one named
  // by its full path, since a tar earlier on the PATH (that of Git, say) may not.
  const top = path.basename(build.url).replace(/\.(tgz|zip)$/, "");
  const members = [...Object.keys(build.files), ...Object.keys(DOCS)].map((f) => `${top}/${f}`);
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  execFileSync(tar, ["-xf", archive, "-C", work, ...members], { stdio: "inherit" });

  const staged = path.join(work, "gmsh");
  for (const [from, to] of Object.entries({ ...build.files, ...DOCS })) {
    const dest = path.join(staged, to);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(path.join(work, top, from), dest);
  }
  if (target === "linux-x64") {
    // The copies of the build environment (conda-forge, built for an old C library and so widely usable) where there
    // are any, else the system's own.
    const dirs = [process.env.OCCT_LIBS, process.env.CONDA_PREFIX && path.join(process.env.CONDA_PREFIX, "lib")].filter(Boolean);
    let system = "";
    try { system = execFileSync("ldconfig", ["-p"], { encoding: "utf8" }); } catch { /* no ldconfig: the folders above only */ }
    for (const name of LINUX_RUNTIME) {
      const own = dirs.map((d) => path.join(d, name)).find((p) => fs.existsSync(p));
      const sys = new RegExp(`^\\s*${name.replace(/[.+]/g, "\\$&")} \\(libc6,x86-64[^)]*\\) => (\\S+)`, "m").exec(system)?.[1];
      const src = own ?? sys;
      if (!src) throw new Error(`${name}, which gmsh loads, was not found`);
      fs.copyFileSync(fs.realpathSync(src), path.join(staged, "lib", name));
      console.log(`  ${name} from ${src}`);
    }
  }
  if (target !== "windows-x64") for (const f of fs.readdirSync(path.join(staged, "bin"))) fs.chmodSync(path.join(staged, "bin", f), 0o755);
  fs.writeFileSync(path.join(staged, "VERSION"), `${stamp}\n`);

  fs.rmSync(out, { recursive: true, force: true });
  fs.renameSync(staged, out);
  fs.rmSync(work, { recursive: true, force: true });
  const size = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((a, e) => a + (e.isDirectory() ? size(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size), 0);
  console.log(`gmsh ${stamp} in native/gmsh: ${(size(out) / 1e6).toFixed(0)} MB`);
}

if (ci) {
  if (!process.env.GITHUB_ENV) throw new Error("--ci is for the build on GitHub, where GITHUB_ENV names the file of the environment");
  fs.appendFileSync(process.env.GITHUB_ENV, `MILL_GMSH=${exe}\n`);
  console.log(`MILL_GMSH=${exe}`);
}
