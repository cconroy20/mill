// Moving the projected views of a drawing sheet by hand: the stored moves (DrawingSettings.moves) and the offsets
// they give each view. Shared by the sheet layout (drawing.ts) and the drawing dialog (drawingui.ts).
import type { DrawingSettings, V2 } from "./model.ts";

export type Ortho = "front" | "top" | "right" | "left" | "back" | "bottom";
type Moves = DrawingSettings["moves"];
export const ORTHO: Ortho[] = ["front", "top", "right", "left", "back", "bottom"];

/** Whether two projected views stand on different sheets of the drawing; a view carries no view on another sheet. */
export type Apart = (a: Ortho, b: Ortho) => boolean;
const together: Apart = () => false;

/**
 * How far each projected view stands from where the arrangement puts it, paper mm. The front view carries the other
 * projections on its sheet and, while both are shown (`carry`) on one sheet, the right view carries the back view;
 * each view then adds its own move.
 */
export function viewOffsets(mv: Moves, carry: boolean, apart: Apart = together): Record<Ortho, V2> {
  const z: V2 = [0, 0];
  const f = mv.front ?? z;
  const r = mv.right ?? z;
  const add = (...vs: V2[]): V2 => [vs.reduce((a, v) => a + v[0], 0), vs.reduce((a, v) => a + v[1], 0)];
  const fo = (v: Ortho) => (apart("front", v) ? z : f);
  const right = add(fo("right"), r);
  return {
    front: add(f),
    top: add(fo("top"), mv.top ?? z),
    right,
    left: add(fo("left"), mv.left ?? z),
    back: carry && !apart("right", "back") ? add(right, mv.back ?? z) : add(fo("back"), mv.back ?? z),
    bottom: add(fo("bottom"), mv.bottom ?? z),
  };
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** The moves that put the projected views at these offsets (see viewOffsets); the isometric view keeps its place. */
function movesFor(off: Record<Ortho, V2>, carry: boolean, iso: V2 | undefined, apart: Apart): Moves {
  const z: V2 = [0, 0];
  const f = off.front;
  const fo = (v: Ortho) => (apart("front", v) ? z : f);
  const sub = (a: V2, b: V2): V2 => [r1(a[0] - b[0]), r1(a[1] - b[1])];
  const out: Moves = {
    front: sub(f, z),
    top: sub(off.top, fo("top")),
    right: sub(off.right, fo("right")),
    left: sub(off.left, fo("left")),
    back: sub(off.back, carry && !apart("right", "back") ? off.right : fo("back")),
    bottom: sub(off.bottom, fo("bottom")),
  };
  for (const k of ORTHO) if (out[k]![0] === 0 && out[k]![1] === 0) delete out[k];
  if (iso) out.iso = iso;
  return out;
}

/** Move one projected view by d (paper mm) and hold the others where they stand. */
export function moveAlone(mv: Moves, view: Ortho, d: V2, carry: boolean, apart: Apart = together): Moves {
  const off = viewOffsets(mv, carry, apart);
  off[view] = [off[view][0] + d[0], off[view][1] + d[1]];
  return movesFor(off, carry, mv.iso, apart);
}

/** Move the projected views together by d (paper mm): all the projected views, or those of `only` (the views of one sheet). */
export function moveAll(mv: Moves, d: V2, carry: boolean, apart: Apart = together, only: Ortho[] = ORTHO): Moves {
  const off = viewOffsets(mv, carry, apart);
  for (const k of only) off[k] = [off[k][0] + d[0], off[k][1] + d[1]];
  return movesFor(off, carry, mv.iso, apart);
}
