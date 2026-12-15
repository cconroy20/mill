// A helper of the model worker (modelworker.ts), one of several on cores of their own (modelpool.ts). The helper makes
// the meshes of parts and outlines lighter, and shares the tests of a large piece with the other helpers: which shells
// touch (touch.ts, joinPairs and touchPairs), how much of each triangle lies buried in another shell (touch.ts,
// buriedRange), how much of each shell is seen from outside (skin.ts, seenShells), and the support of each way down
// (scaledmodel.ts, supportPlan). Each result equals the one the model worker would find by itself. Messages are handled in the order they come, each
// answered with { id, out } or { id, error }:
//   { kind: "part", key, mesh, stretch, tol }: the part's mesh welded, thickened and made lighter.
//   { kind: "outline", key, corners, scale, wall, tol }: the outline's mesh, made lighter; `corners` holds the corners
//     of the hulls of the outline's parts in their places (placedCorners).
//   { kind: "load", positions, indices, starts, counts }: a mesh of shells, kept until the next load or drop. No answer.
//   { kind: "pairs", known, pairs, r }: the pairs of shells that touch (joinPairs), once the shells joined by `known`
//     are joined; the helper's own groups (a forest) last until the next load.
//   { kind: "buried", from, to, gap }: the buried share of the triangles from `from` up to `to`, or null where none can
//     be buried.
//   { kind: "touch", pairs, r }: every pair of shells among `pairs` that touch (touchPairs).
//   { kind: "seen", from, to }: how much of each shell is seen from the views `from` up to `to` of SKIN_VIEWS.
//   { kind: "plan", down, angle, room, slabs }: the support plan of the mesh laid with `down` toward the bed.
//   { kind: "drop" }: the mesh dropped. No answer.
// The tasks (modelHelper) run apart from a worker too, for the tests.
import { lighten, lightenReady } from "./lighten.ts";
import { outlineStretched, supportPlan, thickened, welded } from "./scaledmodel.ts";
import type { Stretch } from "./scaledmodel.ts";
import { convexHull } from "./hull.ts";
import { buriedRange, joinPairs, shellBox, touchPairs } from "./touch.ts";
import { seenShells } from "./skin.ts";
import type { Box, Shell } from "./touch.ts";
import type { Mesh } from "./printcheck.ts";

/**
 * A helper's tasks: a function that takes each message in turn and gives the answer, with the buffers to hand over, or
 * undefined for a message that takes no answer.
 */
export function modelHelper(): (msg: any) => { reply: object; transfer: ArrayBuffer[] } | undefined {
  let mesh: Mesh | null = null;
  let shells: Shell[] = [];
  let boxes: Box[] = [];
  let up: number[] = [];
  let buried: { gap: number; range: ReturnType<typeof buriedRange> } | null = null;
  const find = (i: number): number => {
    while (up[i] !== i) i = up[i] = up[up[i]];
    return i;
  };
  return (msg) => {
    try {
      const r = handle(msg);
      return r && { reply: { id: msg.id, out: r.out }, transfer: r.transfer };
    } catch (err: any) {
      return { reply: { id: msg.id, error: String(err?.message ?? err) }, transfer: [] };
    }
  };

  function handle(msg: any): { out: unknown; transfer: ArrayBuffer[] } | undefined {
    const meshOut = (m: Mesh | null) => ({ out: m, transfer: m ? [...new Set([m.positions, m.indices].flatMap((a) => (ArrayBuffer.isView(a) ? [a.buffer as ArrayBuffer] : [])))] : [] });
    switch (msg.kind) {
      case "part":
        return meshOut(lighten(thickened(welded(msg.mesh), msg.stretch as Stretch[] | undefined), msg.tol));
      case "outline": {
        const m = outlineStretched(convexHull(msg.corners), msg);
        return meshOut(m ? lighten(m, msg.tol) : null);
      }
      case "load": {
        mesh = { positions: msg.positions, indices: msg.indices };
        shells = Array.from(msg.starts as Int32Array, (start, k) => ({ start, count: msg.counts[k] }));
        boxes = shells.map((s) => shellBox(mesh!, s));
        up = shells.map((_, i) => i);
        buried = null;
        return undefined;
      }
      case "pairs": {
        const known = msg.known as Int32Array;
        for (let k = 0; k < known.length; k += 2) up[find(known[k])] = find(known[k + 1]);
        const out = joinPairs(mesh!, shells, boxes, msg.r, msg.pairs, up);
        return { out, transfer: [out.buffer as ArrayBuffer] };
      }
      case "buried": {
        if (!buried || buried.gap !== msg.gap) buried = { gap: msg.gap, range: buriedRange(mesh!, shells, msg.gap) };
        const range = buried.range;
        if (!range) return { out: null, transfer: [] };
        const out = new Float32Array(msg.to - msg.from);
        range(msg.from, msg.to, out);
        return { out, transfer: [out.buffer as ArrayBuffer] };
      }
      case "touch": {
        const out = touchPairs(mesh!, shells, boxes, msg.r, msg.pairs);
        return { out, transfer: [out.buffer as ArrayBuffer] };
      }
      case "seen": {
        const out = seenShells(mesh!, shells, msg.from, msg.to);
        return { out, transfer: [out.buffer as ArrayBuffer] };
      }
      case "plan":
        return { out: supportPlan({ positions: mesh!.positions, indices: mesh!.indices, shells: shells.map((s) => ({ ...s, name: "" })) }, msg.down, msg.angle, msg.room, msg.slabs), transfer: [] };
      case "drop":
        mesh = null;
        shells = [];
        boxes = [];
        up = [];
        buried = null;
        return undefined;
    }
    throw new Error(`The model helper has no task "${msg.kind}"`);
  }
}

// In a worker, the messages are handled one after another, in order, once the simplifier has loaded.
if (typeof WorkerGlobalScope !== "undefined") {
  const run = modelHelper();
  let queue: Promise<void> = lightenReady;
  self.onmessage = (ev: MessageEvent) => {
    const msg = ev.data;
    queue = queue.then(() => {
      const r = run(msg);
      if (r) self.postMessage(r.reply, { transfer: r.transfer });
    });
  };
}
