// A hole found in a solid from its geometry (see recognize.ts), and the grouping used to list such holes.
// Kept apart from the recognition itself so that the interface does not load the geometry kernel.
import type { V3 } from "./model.ts";

export interface RecognizedHole {
  /** Center of the hole at its open end (the entry), and the unit direction into the part. */
  at: V3;
  dir: V3;
  diameter: number;
  /** Length of the bore at this diameter. */
  depth: number;
  through: boolean;
  /** The hole ends in a cone (a drill point). */
  point?: boolean;
  cbore?: { diameter: number; depth: number };
  csink?: { diameter: number; angle: number };
  /** Hash codes of the faces that make the hole. */
  faces: number[];
  /** The persistent name of the wall of the bore (src/naming.ts), if the solid has names. */
  name?: string;
}

/** Holes with the same sizes and direction, for a list such as "4 x 3.4 through". */
export function groupHoles(holes: RecognizedHole[]): { key: string; holes: RecognizedHole[] }[] {
  const r = (v: number) => Math.round(v * 1e4) / 1e4;
  const groups = new Map<string, RecognizedHole[]>();
  for (const h of holes) {
    const key = JSON.stringify([r(h.diameter), h.through ? "thru" : r(h.depth), h.cbore ? [r(h.cbore.diameter), r(h.cbore.depth)] : 0, h.csink ? [r(h.csink.diameter), r(h.csink.angle)] : 0, h.dir.map((v) => Math.round(v * 1e6) / 1e6)]);
    groups.set(key, [...(groups.get(key) ?? []), h]);
  }
  return [...groups].map(([key, hs]) => ({ key, holes: hs }));
}
