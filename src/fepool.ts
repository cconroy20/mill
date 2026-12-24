// Worker threads for the sparse algebra of the finite-element analysis (fesolve.ts, feeigen.ts). The solvers are
// synchronous loops, so the main thread hands out an operation through a block of shared memory and waits with Atomics.
// Each operation is cut into chunks. The threads (the main thread too) claim chunks one at a time, by compare-and-swap
// on a counter that only grows, inside the range of claims of the operation, so a slower core takes fewer chunks and a
// thread that wakes late finds the operation finished and claims nothing. The main thread waits only for chunks other
// threads have claimed, never for a thread that has not started. The operation itself (its code, chunks, numbers and
// arrays) goes to each worker by message, read on the spot with receiveMessageOnPort and matched by its generation.
// Arrays must live in shared memory (`f64`, `i32`): an operation on other arrays runs on the main thread alone.
//
// Threads exist only where Node's worker_threads do (the desktop app's kernel process, and the tests in Node); in the
// browser's WebAssembly worker everything runs on one thread. MILL_FE_THREADS sets the number of threads (1: none).
import * as K from "./fepar.ts";

/** The operations, as the workers know them (feworker.ts). */
export const OP = { mv: 1, res: 2, mvAdd: 3, mulGroups: 5, mulCount: 6, mulFill: 7, dots: 8, subtract: 9, combine: 10, gram: 11, cheb: 12 } as const;

/** Places in the control block: the generation of the current operation, the claims made, the chunks finished, a failure. */
export const C = { gen: 0, next: 1, fin: 2, error: 3 } as const;
const CTRL_INTS = 16;

/** An operation as the threads receive it: claims base to base + chunks − 1 belong to it. */
export interface Task {
  gen: number;
  op: number;
  chunks: number;
  base: number;
  ints: number[];
  arrays: any[];
}

type Arr = Int32Array | Float64Array | Uint8Array;

/** The message that asks a worker to collect its garbage. */
export const COLLECT = "collect";

export interface Pool {
  /** The number of threads, the main thread included. */
  threads: number;
  /** Runs operation `op` in `chunks` chunks on all threads: `ints` go to the control block, `arrays` to each worker. */
  run(op: number, chunks: number, ints: number[], arrays: (Arr | Arr[] | null)[]): void;
  /** Asks each worker to collect its garbage before its next operation. */
  collect(): void;
}

let pool: Pool | null | undefined;

/** Whether an array lives in shared memory. */
export const isShared = (a: Arr | null): boolean => !a || (typeof SharedArrayBuffer !== "undefined" && a.buffer instanceof SharedArrayBuffer);

/** Float64Array of n zeros, in shared memory where there are threads. */
export function f64(n: number): Float64Array {
  return getPool() ? new Float64Array(new SharedArrayBuffer(n * 8)) : new Float64Array(n);
}
export function i32(n: number): Int32Array {
  return getPool() ? new Int32Array(new SharedArrayBuffer(n * 4)) : new Int32Array(n);
}
export function u8(n: number): Uint8Array {
  return getPool() ? new Uint8Array(new SharedArrayBuffer(n)) : new Uint8Array(n);
}
/** A copy of an array in shared memory where there are threads. */
export function sharedCopy<T extends Arr>(a: T): T {
  if (!getPool() || isShared(a)) return a;
  const b = new (a.constructor as any)(new SharedArrayBuffer(a.byteLength)) as T;
  b.set(a as any);
  return b;
}

let gcFn: (() => void) | null | undefined;
/** A full garbage collection of the calling thread, where the runtime allows one (a worker, after `collect`). */
export function fullGc(): void {
  if (gcFn === undefined) {
    gcFn = null;
    try {
      const builtin = (globalThis as any).process.getBuiltinModule;
      builtin("node:v8").setFlagsFromString("--expose-gc");
      gcFn = builtin("node:vm").runInNewContext("gc");
    } catch {
      gcFn = null;
    }
  }
  gcFn?.();
}

/**
 * Frees the shared arrays no thread still uses. The memory of a SharedArrayBuffer is freed only after every thread
 * that saw the buffer has collected its handle. The workers allocate little, so they rarely collect on their own: left
 * alone, the products of the multigrid setup and the vectors of past eigen-solver steps stay in memory, gigabytes on
 * a large study. Each worker collects when it next wakes, before its next operation. With `main` the calling thread
 * collects at once as well, which takes a fraction of a second on a large study: for the few large arrays of the
 * multigrid setup, which the calling thread too is slow to collect.
 */
export function collect(main = false): void {
  const p = getPool();
  if (!p) return;
  p.collect();
  if (main) fullGc();
}

let asked: number | undefined;
/**
 * The number of threads a study asks for (the advanced section of the panel), the main thread included; undefined for
 * the default. It takes effect only before the threads start: an analysis has a process of its own, which starts them
 * at its first solve.
 */
export function setThreads(n: number | undefined): void {
  if (pool === undefined) asked = n !== undefined && n >= 1 ? Math.floor(n) : undefined;
}

/** The threads, started at the first call; null where there are none. */
export function getPool(): Pool | null {
  if (pool !== undefined) return pool;
  pool = null;
  const proc: any = typeof process !== "undefined" ? process : null;
  const builtin = proc?.getBuiltinModule;
  if (!builtin || typeof SharedArrayBuffer === "undefined") return pool;
  const os = builtin("node:os");
  const wanted = Number(asked ?? proc.env?.MILL_FE_THREADS ?? os.availableParallelism?.() ?? os.cpus().length);
  const threads = Math.max(1, Math.min(32, Math.floor(wanted) || 1));
  if (threads < 2) return pool;
  try {
    pool = startPool(builtin, threads);
  } catch (err) {
    console.warn(`the analysis runs on one thread: ${String((err as any)?.message ?? err)}`);
    pool = null;
  }
  return pool;
}

function startPool(builtin: (name: string) => any, threads: number): Pool {
  const wt = builtin("node:worker_threads");
  const fs = builtin("node:fs");
  const path = builtin("node:path");
  const url = builtin("node:url");
  const ctrl = new Int32Array(new SharedArrayBuffer(CTRL_INTS * 4));
  // The worker's program: fe-worker.cjs beside the bundled kernel process, else feworker.ts beside this file.
  const here = url.fileURLToPath(import.meta.url);
  const bundled = path.join(path.dirname(here), "fe-worker.cjs");
  const make = (workerData: any, transferList: any[]) => {
    if (fs.existsSync(bundled)) {
      // Read and run as text: the file may sit inside the app's archive, which worker_threads cannot open.
      return new wt.Worker(fs.readFileSync(bundled, "utf8"), { eval: true, workerData, transferList });
    }
    return new wt.Worker(new URL("./feworker.ts", import.meta.url), { workerData, transferList });
  };
  const ports: any[] = [];
  const workers: any[] = [];
  for (let t = 1; t < threads; t++) {
    const { port1, port2 } = new wt.MessageChannel();
    const w = make({ ctrl, port: port2 }, [port2]);
    w.unref();
    port1.unref?.();
    ports.push(port1);
    workers.push(w);
  }
  const main = new Worktable();
  let gen = 0;
  return {
    threads,
    run(op, chunks, ints, arrays) {
      gen++;
      main.failure = null;
      const task: Task = { gen, op, chunks, base: Atomics.load(ctrl, C.next), ints, arrays };
      for (const p of ports) p.postMessage(task);
      Atomics.store(ctrl, C.fin, 0);
      Atomics.store(ctrl, C.error, 0);
      Atomics.store(ctrl, C.gen, gen);
      Atomics.notify(ctrl, C.gen);
      main.work(ctrl, task);
      for (;;) {
        const fin = Atomics.load(ctrl, C.fin);
        if (fin >= chunks) break;
        Atomics.wait(ctrl, C.fin, fin);
      }
      if (Atomics.load(ctrl, C.error)) throw new Error(main.failure ?? "a worker thread of the analysis failed");
    },
    collect() {
      for (const p of ports) p.postMessage(COLLECT);
    },
  };
}

/** The scratch arrays of one thread, and the code that runs the chunks of an operation. */
export class Worktable {
  private mark = new Int32Array(0);
  private acc = new Float64Array(0);

  private scratch(m: number, dmax: number): { mark: Int32Array; acc: Float64Array } {
    if (this.mark.length < m) this.mark = new Int32Array(m);
    if (this.acc.length < m * dmax) this.acc = new Float64Array(m * dmax);
    return { mark: this.mark, acc: this.acc };
  }

  /** The message of the last failure on this thread. */
  failure: string | null = null;

  /** Claims chunks of the task until none are left; counts each chunk finished, failed or not. */
  work(ctrl: Int32Array, task: Task): void {
    const { op, chunks, base, ints, arrays: A } = task;
    const a = (k: number) => ints[k];
    if (op === OP.mulCount || op === OP.mulFill) this.scratch(a(0), Math.max(1, a(1))).mark.fill(-1, 0, a(0));
    for (;;) {
      const k = Atomics.load(ctrl, C.next);
      if (k < base || k >= base + chunks) return;
      if (Atomics.compareExchange(ctrl, C.next, k, k + 1) !== k) continue;
      try {
        this.chunk(op, k - base, a, A);
      } catch (err) {
        this.failure = String((err as any)?.stack ?? err);
        Atomics.store(ctrl, C.error, 1);
      }
      if (Atomics.add(ctrl, C.fin, 1) + 1 === chunks) Atomics.notify(ctrl, C.fin);
    }
  }

  private chunk(op: number, c: number, a: (k: number) => number, A: any[]): void {
    {
      switch (op) {
        case OP.mv: {
          const split = A[5] as Int32Array;
          K.mvRows(A[0], A[1], A[2], A[3], A[4], split[c], split[c + 1]);
          break;
        }
        case OP.res: {
          const split = A[6] as Int32Array;
          K.resRows(A[0], A[1], A[2], A[3], A[4], A[5], split[c], split[c + 1]);
          break;
        }
        case OP.mvAdd: {
          const split = A[5] as Int32Array;
          K.mvAddRows(A[0], A[1], A[2], A[3], A[4], split[c], split[c + 1]);
          break;
        }
        case OP.mulGroups: {
          const split = A[4] as Int32Array;
          K.mulGroups(A[0], A[1], A[2], split[c], split[c + 1], A[3]);
          break;
        }
        case OP.mulCount: {
          const split = A[8] as Int32Array;
          K.mulCount(A[0], A[1], A[2], A[3], A[4], A[5], split[c], split[c + 1], A[6], A[7], this.mark);
          break;
        }
        case OP.mulFill: {
          const split = A[13] as Int32Array;
          const { mark, acc } = this.scratch(a(0), Math.max(1, a(1)));
          K.mulFill(A[0], A[1], A[2], A[3], A[4], A[5], a(0), A[6], A[7], A[8], split[c], split[c + 1], A[9], A[10], A[11], mark, acc);
          break;
        }
        // Vector operations over chunks of a fixed number of rows, a(0); partial sums go to place c of the output.
        case OP.dots: {
          const [as, b, out] = A as [Float64Array[], Float64Array, Float64Array];
          const i0 = c * a(0);
          K.dotsRange(as, b, out, c * as.length, i0, Math.min(b.length, i0 + a(0)));
          break;
        }
        case OP.subtract: {
          const [qs, h, v] = A as [Float64Array[], Float64Array, Float64Array];
          const i0 = c * a(0);
          K.subtractRange(qs, h, v, i0, Math.min(v.length, i0 + a(0)));
          break;
        }
        case OP.combine: {
          const [vs, cm, out] = A as [Float64Array[], Float64Array, Float64Array[]];
          const i0 = c * a(0);
          K.combineRange(vs, cm, a(1), a(2), out, i0, Math.min(vs[0].length, i0 + a(0)));
          break;
        }
        case OP.gram: {
          const [S, AS, BS, out] = A as [Float64Array[], Float64Array[], Float64Array[], Float64Array];
          const i0 = c * a(0);
          K.gramRange(S, AS, BS, out, c * 2 * S.length * S.length, i0, Math.min(S[0].length, i0 + a(0)));
          break;
        }
        case OP.cheb: {
          const split = A[6] as Int32Array;
          const f = A[7] as Float64Array;
          K.chebRange(A[0], A[1], A[2], A[3], A[4], A[5], f[0], f[1], split[c], split[c + 1]);
          break;
        }
        default:
          throw new Error(`unknown operation ${op}`);
      }
    }
  }
}
