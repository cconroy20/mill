// Helpers of the model worker on cores of their own (modelhelper.ts): the work of a large piece is shared among them
// in small tasks, each handed to the next helper free, so that a helper with a long task holds up no other. The model
// worker (modelworker.ts) makes the pool; makePieces (modelpieces.ts) uses the pool through ModelHelp.
import { groupsOf, nearPairs, shellBox } from "./touch.ts";
import type { Shell } from "./touch.ts";
import type { Mesh } from "./printcheck.ts";
import type { Stretch, SupportPlan } from "./scaledmodel.ts";
import type { V3 } from "./model.ts";
import { SKIN_VIEWS } from "./skin.ts";

/** The work makePieces hands to helpers, each answer equal to the one makePieces would find by itself. */
export interface ModelHelp {
  /** Meshes with at least this many triangles are shared among the helpers; smaller ones are handled at home. */
  from: number;
  /**
   * The lighter mesh of each part (welded, thickened by `stretch`, then made lighter to `tol`) and of each outline
   * (outlineSolid, then made lighter), by key; null where an outline spans no solid. `corners` gives the corners of the
   * hulls of an outline's parts in their places (placedCorners), of which there are `points`; the corners are found
   * as the outline's turn comes.
   */
  light(
    parts: { key: string; mesh: Mesh; stretch?: Stretch[] }[],
    outlines: { key: string; points: number; corners: () => Float64Array }[],
    put: { tol: number; scale: number; wall: number },
  ): Promise<[string, Mesh | null][]>;
  /** The solid of each shell: shellGroups(m, shells, r). */
  groups(m: Mesh, shells: Shell[], r: number): Promise<number[]>;
  /** The buried share of each triangle: buriedFaces(m, shells, gap), or null where no triangle can be buried. */
  buried(m: Mesh, shells: Shell[], gap: number): Promise<Float32Array | null>;
  /** How much of each shell is seen from outside: seenShells(m, shells), the views shared among the helpers. */
  seen(m: Mesh, shells: Shell[]): Promise<Float64Array>;
  /** Of the pairs of shells (i, j in turn), those that touch: touchPairs(m, shells, boxes, r, pairs). */
  touch(m: Mesh, shells: Shell[], pairs: Int32Array, r: number): Promise<Int32Array>;
  /** The support plan of each way down: supportPlan(m, down, angle, room, slabs), a way down to a task. */
  plan(m: Mesh, shells: Shell[], downs: V3[], angle: number, room: V3, slabs: boolean): Promise<SupportPlan[]>;
  /** The helpers stopped. */
  close(): void;
}

/** About this many tasks for each helper in a shared test, so that the helpers finish together. A convention of this program. */
const TASKS_EACH = 32;

/**
 * The most triangles of parts being made lighter at one time, across the helpers, unless one part by itself has more.
 * Making a part lighter takes approximately 450 bytes of script memory for each triangle (measured on a ball of 638,400
 * triangles). The workers of a window share one pool of that memory (4 GB in Chromium), so that eight large parts at
 * once could exhaust the pool of a window that already holds a large assembly. Helpers in processes of their own (the
 * desktop app) each have a pool of their own; there the budget keeps the memory of the computer free for the window.
 * The corners of an outline count as a sixteenth of a triangle each. Conventions of this program.
 */
const LIGHT_BUDGET = 1_000_000;
const POINTS_PER_TRIANGLE = 16;

/** What the pool needs of a worker; the tests give helpers of their own that run in place. */
export type HelperWorker = Pick<Worker, "postMessage" | "terminate"> & { onmessage: ((ev: MessageEvent) => void) | null; onerror: ((ev: ErrorEvent) => void) | null };

/**
 * A pool of `n` helpers sharing meshes of at least `from` triangles. `start` gives the k-th helper: by default a worker
 * (modelhelper.ts); in the desktop app, a process behind a port (modelworker.ts).
 */
export function modelPool(n: number, from: number, start: (k: number) => HelperWorker = () => new Worker(new URL("./modelhelper.ts", import.meta.url), { type: "module" })): ModelHelp {
  const helpers = Array.from({ length: n }, (_, k) => start(k));
  let seq = 0;
  const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  let broken: Error | null = null;
  const fail = (err: Error) => {
    broken ??= err;
    for (const w of waiting.values()) w.reject(err);
    waiting.clear();
  };
  for (const w of helpers) {
    w.onmessage = (ev: MessageEvent) => {
      const r = ev.data;
      const p = waiting.get(r.id);
      waiting.delete(r.id);
      if (r.error !== undefined) p?.reject(new Error(r.error));
      else p?.resolve(r.out);
    };
    w.onerror = (ev) => {
      ev.preventDefault();
      fail(new Error(ev.message || "A helper of the model stopped"));
    };
  }
  const ask = <T>(h: number, msg: object, transfer: ArrayBuffer[] = []): Promise<T> => {
    if (broken) return Promise.reject(broken);
    const id = ++seq;
    return new Promise<T>((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      helpers[h].postMessage({ ...msg, id }, transfer);
    });
  };
  const tell = (h: number, msg: object) => helpers[h].postMessage(msg);
  /** The tasks, each given to the next helper free, in order; `task` makes the k-th message for helper h. */
  const share = async <T>(count: number, task: (k: number, h: number) => { msg: object; transfer?: ArrayBuffer[] }, got: (k: number, out: T) => void): Promise<void> => {
    let next = 0;
    await Promise.all(
      helpers.map(async (_, h) => {
        while (next < count) {
          const k = next++;
          const t = task(k, h);
          got(k, await ask<T>(h, t.msg, t.transfer));
        }
      }),
    );
  };
  /** The mesh of shells handed to each helper (a copy each), for the tests that follow, until `drop`. */
  const load = (m: Mesh, shells: Shell[]) => {
    const starts = Int32Array.from(shells, (s) => s.start);
    const counts = Int32Array.from(shells, (s) => s.count);
    for (let h = 0; h < helpers.length; h++) tell(h, { kind: "load", positions: m.positions, indices: m.indices, starts, counts });
  };
  const drop = () => {
    for (let h = 0; h < helpers.length; h++) tell(h, { kind: "drop" });
  };
  return {
    from,
    async light(parts, outlines, put) {
      // The largest first: the triangles of a part's mesh, or the corners of an outline's hulls.
      type Task = { key: string; size: number; msg: () => { msg: object; transfer?: ArrayBuffer[] } };
      const tasks: Task[] = [
        ...parts.map((p) => ({ key: p.key, size: p.mesh.indices.length / 3, msg: () => ({ msg: { kind: "part", key: p.key, mesh: p.mesh, stretch: p.stretch, tol: put.tol } }) })),
        ...outlines.map((o) => ({
          key: o.key,
          size: o.points / POINTS_PER_TRIANGLE,
          msg: () => {
            const corners = o.corners();
            return { msg: { kind: "outline", key: o.key, corners, scale: put.scale, wall: put.wall, tol: put.tol }, transfer: [corners.buffer as ArrayBuffer] };
          },
        })),
      ].sort((a, b) => b.size - a.size);
      // Each helper takes the largest task left that keeps the work in hand within LIGHT_BUDGET, or waits for a task
      // to finish; a helper takes any task when no other task is in hand.
      const out: [string, Mesh | null][] = [];
      let held = 0;
      let wake: (() => void)[] = [];
      const freed = () => {
        const w = wake;
        wake = [];
        for (const f of w) f();
      };
      await Promise.all(
        helpers.map(async (_, h) => {
          while (tasks.length) {
            const k = held === 0 ? 0 : tasks.findIndex((t) => held + t.size <= LIGHT_BUDGET);
            if (k < 0) {
              await new Promise<void>((resolve) => wake.push(resolve));
              continue;
            }
            const [t] = tasks.splice(k, 1);
            held += t.size;
            try {
              const m = t.msg();
              out.push([t.key, await ask<Mesh | null>(h, m.msg, m.transfer)]);
            } finally {
              held -= t.size;
              freed();
            }
          }
          freed();
        }),
      );
      return out;
    },
    async groups(m, shells, r) {
      const boxes = shells.map((s) => shellBox(m, s));
      const pairs = nearPairs(boxes, r);
      const count = pairs.length / 2;
      const size = Math.max(64, Math.ceil(count / (helpers.length * TASKS_EACH)));
      // The pairs found to touch, and how many of them each helper knows: a helper joins the pairs the others found
      // before testing more, and so skips the pairs already in one group.
      const found: number[] = [];
      const known = helpers.map(() => 0);
      load(m, shells);
      try {
        await share<Int32Array>(
          Math.ceil(count / size),
          (k, h) => {
            const news = Int32Array.from(found.slice(known[h]));
            known[h] = found.length;
            const chunk = pairs.slice(2 * k * size, 2 * Math.min(count, (k + 1) * size));
            return { msg: { kind: "pairs", known: news, pairs: chunk, r }, transfer: [news.buffer, chunk.buffer] };
          },
          (_, got) => {
            for (const x of got) found.push(x);
          },
        );
      } finally {
        drop();
      }
      return groupsOf(shells.map((_, i) => i), found);
    },
    async buried(m, shells, gap) {
      const nt = m.indices.length / 3;
      const size = Math.max(2048, Math.ceil(nt / (helpers.length * TASKS_EACH)));
      const out = new Float32Array(nt);
      let none = false;
      load(m, shells);
      try {
        await share<Float32Array | null>(
          Math.ceil(nt / size),
          (k) => ({ msg: { kind: "buried", from: k * size, to: Math.min(nt, (k + 1) * size), gap } }),
          (k, got) => {
            if (got) out.set(got, k * size);
            else none = true;
          },
        );
      } finally {
        drop();
      }
      return none ? null : out;
    },
    async seen(m, shells) {
      // Two views to a task: the views of a piece take approximately the same time.
      const views = SKIN_VIEWS.length;
      const out = new Float64Array(shells.length);
      load(m, shells);
      try {
        await share<Float64Array>(
          Math.ceil(views / 2),
          (k) => ({ msg: { kind: "seen", from: 2 * k, to: Math.min(views, 2 * k + 2) } }),
          (_, got) => {
            for (let i = 0; i < got.length; i++) out[i] += got[i];
          },
        );
      } finally {
        drop();
      }
      return out;
    },
    async touch(m, shells, pairs, r) {
      const count = pairs.length / 2;
      const size = Math.max(64, Math.ceil(count / (helpers.length * TASKS_EACH)));
      const found: number[] = [];
      load(m, shells);
      try {
        await share<Int32Array>(
          Math.ceil(count / size),
          (k) => {
            const chunk = pairs.slice(2 * k * size, 2 * Math.min(count, (k + 1) * size));
            return { msg: { kind: "touch", pairs: chunk, r }, transfer: [chunk.buffer] };
          },
          (_, got) => {
            for (const x of got) found.push(x);
          },
        );
      } finally {
        drop();
      }
      return Int32Array.from(found);
    },
    async plan(m, shells, downs, angle, room, slabs) {
      const out: SupportPlan[] = [];
      load(m, shells);
      try {
        await share<SupportPlan>(
          downs.length,
          (k) => ({ msg: { kind: "plan", down: downs[k], angle, room, slabs } }),
          (k, got) => (out[k] = got),
        );
      } finally {
        drop();
      }
      return out;
    },
    close() {
      for (const w of helpers) w.terminate();
      fail(new Error("The helpers of the model were stopped"));
    },
  };
}
