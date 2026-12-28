// Gmsh (https://gmsh.info, GPL-2.0-or-later) run as a program of its own to mesh a solid for the finite-element
// analysis (fe.ts). Node only: the desktop app's kernel process (nativehost.ts) and the tests use this file; the
// WebAssembly kernel in a browser has no way to run a program, so the analysis is a feature of the desktop app.
//
// The solid goes to gmsh as an OpenCASCADE BREP file, which gmsh reads with its own OpenCASCADE. Gmsh makes
// second-order tetrahedra (the nodes on curved faces placed on the surface) and writes them in its MSH 2.2 text format.
// The program is looked for in MILL_GMSH, in the app (resources/gmsh, from scripts/fetch-gmsh.mjs), on the PATH, then
// where Homebrew and Linux packages put it.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Run a program; resolves with its output, or rejects with the last lines it wrote. */
function run(exe: string, args: string[], opts: { cwd?: string; timeout: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(exe, args, { cwd: opts.cwd, timeout: opts.timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        // gmsh ends with a summary ("2 errors", "Check the full log", a rule): the errors themselves come before it.
        const lines = `${stdout}\n${stderr}`.trim().split("\n").filter((l) => /error|Error/.test(l));
        const real = lines.filter((l) => !/\d+ errors?$|full log|-{6}/.test(l));
        const tail = (real.length ? real.slice(0, 3) : lines.slice(-3)).map((l) => l.replace(/^Error\s*:\s*/, "")).join("; ");
        reject(Object.assign(err, { tail }));
      } else resolve(`${stdout}\n${stderr}`);
    });
  });
}

/** The copy of gmsh in the desktop app (bin/ beside lib/, the layout the program expects), or null outside the app. */
function bundled(): string | null {
  const res = (process as any).resourcesPath as string | undefined;
  return res ? join(res, "gmsh", "bin", process.platform === "win32" ? "gmsh.exe" : "gmsh") : null;
}

function candidates(): string[] {
  return [process.env.MILL_GMSH, bundled(), "gmsh", "/opt/homebrew/bin/gmsh", "/usr/local/bin/gmsh", "/usr/bin/gmsh", process.platform === "win32" ? "C:\\Program Files\\gmsh\\gmsh.exe" : ""].filter((c): c is string => !!c);
}

let found: Promise<string | null> | null = null;
/** Why the app's own copy did not start, for the message when no gmsh runs. */
let bundledFailure = "";

/** The first gmsh that runs and reports a version 4 or later, or null. A gmsh that fails to start is passed over. */
export function findGmsh(): Promise<string | null> {
  found ??= (async () => {
    for (const exe of candidates()) {
      try {
        const out = await run(exe, ["-version"], { timeout: 20000 });
        const v = /(\d+)\.(\d+)\.(\d+)/.exec(out);
        if (v && +v[1] >= 4) return exe;
      } catch (err: any) {
        // not there, or not runnable
        if (exe === bundled() && existsSync(exe)) bundledFailure = err.tail || err.code || (err.signal ? `stopped by ${err.signal}` : err.message);
      }
    }
    return null;
  })();
  return found;
}

/** Where to get gmsh, for the message when none is found. */
export const GMSH_MISSING = "The analysis needs gmsh, which was not found. On a Mac: brew install gmsh. Other systems: a package named gmsh, or the program from gmsh.info, with MILL_GMSH set to the path of the program.";

/** The message when no gmsh runs: in the app, the copy that comes with the app failed to start. */
export function gmshMissing(): string {
  if (!bundledFailure) return GMSH_MISSING;
  const mac = process.platform === "darwin" ? " If macOS blocked the program, the Terminal command xattr -dr com.apple.quarantine /Applications/Mill.app releases the app." : "";
  return `The copy of gmsh in Mill did not start (${bundledFailure}).${mac} MILL_GMSH can name another copy of gmsh.`;
}

/**
 * Mesh the solid of a BREP file with second-order tetrahedra of at most `size` mm, finer where the faces curve, down to
 * `min` mm (a fiftieth of `size` by default). Returns the mesh in the MSH 2.2 text format.
 */
export async function meshWithGmsh(brep: string, size: number, opts: { timeout?: number; min?: number } = {}): Promise<string> {
  const exe = await findGmsh();
  if (!exe) throw new Error(gmshMissing());
  const dir = await mkdtemp(join(tmpdir(), "mill-fe-"));
  try {
    await writeFile(join(dir, "part.brep"), brep);
    // straight: second-order elements with their middle nodes on the straight edges, for a part whose curved elements
    // gmsh cannot unfold.
    const geo = (straight: boolean) =>
      [
        'SetFactory("OpenCASCADE");',
        'Merge "part.brep";',
        `Mesh.MeshSizeMax = ${size};`,
        `Mesh.MeshSizeMin = ${opts.min ?? size / 50};`,
        // Twelve elements around a full circle of a curved face.
        "Mesh.MeshSizeFromCurvature = 12;",
        "Mesh.ElementOrder = 2;",
        // Curved second-order elements can fold where the mesh is coarse on a tight curve; gmsh straightens those.
        straight ? "Mesh.SecondOrderLinear = 1;" : "Mesh.HighOrderOptimize = 2;",
        "Mesh.Optimize = 1;",
        "Mesh.SaveAll = 1;",
        "Mesh.MshFileVersion = 2.2;",
        "Mesh.Binary = 0;",
        "General.Verbosity = 2;",
        "Mesh 3;",
        'Save "part.msh";',
      ].join("\n");
    const mesh = async (straight: boolean) => {
      await writeFile(join(dir, "part.geo"), geo(straight));
      await run(exe, ["part.geo", "-nopopup", "-"], { cwd: dir, timeout: opts.timeout ?? 10 * 60000 });
    };
    try {
      await mesh(false).catch(async (err: any) => {
        // Where gmsh cannot unfold the curved elements, the part is meshed again with straight ones.
        if (err.killed || !/ScaledJac|Optimization failed|negative|invalid/i.test(err.tail ?? "")) throw err;
        await mesh(true);
      });
    } catch (err: any) {
      if (err.killed) throw new Error("gmsh took too long to mesh the part: try a larger element size");
      throw new Error(`gmsh could not mesh the part${err.tail ? `: ${err.tail}` : ""}`);
    }
    return await readFile(join(dir, "part.msh"), "utf8");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
