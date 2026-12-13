// IGES files: how to tell one, and the name of the STEP file it becomes. The native kernel reads IGES and the
// program continues with STEP text (see igesToSTEP in asmkernel.ts), so the files take the paths of STEP files.

/** The message of the WebAssembly kernel when an IGES file is read or written: its build of OpenCASCADE has no IGES classes. */
export const NO_IGES = "IGES files need the native kernel of the desktop app. The built-in WebAssembly kernel has no IGES reader or writer";

/** True for an IGES file, by its extension or by its first line (columns 73 to 80 of the first record read "S      1" or "S0000001"). */
export function isIges(name: string, text: string): boolean {
  if (/\.(igs|iges)$/i.test(name)) return true;
  return /^S\s*0*1$/.test(text.slice(72, 80));
}

/** The name of the STEP file that stands for an IGES file. */
export function stepNameOfIges(name: string): string {
  return /\.(igs|iges)$/i.test(name) ? name.replace(/\.(igs|iges)$/i, ".step") : `${name}.step`;
}
