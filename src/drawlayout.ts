// Moving the projected views of a drawing sheet by hand: the stored moves (DrawingSettings.moves) and the offsets
// they give each view. Shared by the sheet layout (drawing.ts) and the drawing dialog (drawingui.ts).
import type { DrawingSettings, V2 } from "./model.ts";

export type Ortho = "front" | "top" | "right" | "left" | "back" | "bottom";
type Moves = DrawingSettings["moves"];
export const ORTHO: Ortho[] = ["front", "top", "right", "left", "back", "bottom"];

/**
 * How far each projected view stands from where the arrangement puts it, paper mm. The front view carries the other
 * projections and, while both are shown (`carry`), the right view carries the back view; each view then adds its
 * own move.
 */
export function viewOffsets(mv: Moves, carry: boolean): Record<Ortho, V2> {
  const z: V2 = [0, 0];
  const f = mv.front ?? z;
  const r = mv.right ?? z;
  const add = (...vs: V2[]): V2 => [vs.reduce((a, v) => a + v[0], 0), vs.reduce((a, v) => a + v[1], 0)];
  return {
    front: add(f),
    top: add(f, mv.top ?? z),
    right: add(f, r),
    left: add(f, mv.left ?? z),
    back: add(f, carry ? r : z, mv.back ?? z),
    bottom: add(f, mv.bottom ?? z),
  };
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** The moves that put the projected views at these offsets (see viewOffsets); the isometric view keeps its place. */
function movesFor(off: Record<Ortho, V2>, carry: boolean, iso: V2 | undefined): Moves {
  const f = off.front;
  const sub = (a: V2, ...bs: V2[]): V2 => [r1(a[0] - bs.reduce((t, b) => t + b[0], 0)), r1(a[1] - bs.reduce((t, b) => t + b[1], 0))];
  const r = sub(off.right, f);
  const out: Moves = { front: sub(f), top: sub(off.top, f), right: r, left: sub(off.left, f), back: sub(off.back, f, carry ? r : [0, 0]), bottom: sub(off.bottom, f) };
  for (const k of ORTHO) if (out[k]![0] === 0 && out[k]![1] === 0) delete out[k];
  if (iso) out.iso = iso;
  return out;
}

/** Move one projected view by d (paper mm) and hold the others where they stand. */
export function moveAlone(mv: Moves, view: Ortho, d: V2, carry: boolean): Moves {
  const off = viewOffsets(mv, carry);
  off[view] = [off[view][0] + d[0], off[view][1] + d[1]];
  return movesFor(off, carry, mv.iso);
}

/** Move all the projected views together by d (paper mm). */
export function moveAll(mv: Moves, d: V2, carry: boolean): Moves {
  const off = viewOffsets(mv, carry);
  for (const k of ORTHO) off[k] = [off[k][0] + d[0], off[k][1] + d[1]];
  return movesFor(off, carry, mv.iso);
}
