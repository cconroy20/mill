// Build on GitHub: where the OpenCASCADE that micromamba installed lives on this machine, written to the
// environment of the later steps. Usage: node scripts/ci-env.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const win = process.platform === "win32";
const prefix = path.join(os.homedir(), "micromamba", "envs", "occt");
// Where the CMake package of OpenCASCADE, its libraries and its programs are.
const cmakePrefix = win ? path.join(prefix, "Library") : prefix;
const libs = win ? path.join(prefix, "Library", "bin") : path.join(prefix, "lib");
const bin = win ? path.join(prefix, "Library", "bin") : path.join(prefix, "bin");
for (const dir of [prefix, libs]) if (!fs.existsSync(dir)) throw new Error(`not found: ${dir}`);
const env = { OCCT_PREFIX: prefix, OCCT_CMAKE_PREFIX: cmakePrefix, OCCT_LIBS: libs, MILL_LIB_DIR: libs };
fs.appendFileSync(process.env.GITHUB_ENV, Object.entries(env).map(([k, v]) => `${k}=${v}\n`).join(""));
// The tools of the environment (cmake, ninja, patchelf), and on Windows the libraries the tests load.
fs.appendFileSync(process.env.GITHUB_PATH, `${bin}\n`);
console.log(env);
console.log(fs.readdirSync(libs).filter((f) => /TKernel/i.test(f)));
