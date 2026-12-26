// The examples that ship with the app, in public/examples (built by scripts/examples.ts). File > Open Example, the
// command palette and the Help panel open them as new, unsaved documents, so that Save asks where to put a copy.
export interface Example {
  /** The file in public/examples. */
  file: string;
  /** The name of the example, as the menus show it. */
  name: string;
  /** The label in File > Open Example of the desktop app (electron/main.cjs keeps the same list). */
  label: string;
  /** One line on what the example shows. */
  tip: string;
}

export const EXAMPLES: Example[] = [
  { file: "bracket.mill", name: "Motor Bracket", label: "Motor Bracket (part)", tip: "A machined bracket for a NEMA 17 motor, with parameters, holes, slots, gussets, fillets and chamfers" },
  { file: "engine.millasm", name: "Crank Engine", label: "Crank Engine (assembly)", tip: "A single-cylinder engine. A turn of the crankshaft drives the connecting rod and the piston through hinge mates" },
];
