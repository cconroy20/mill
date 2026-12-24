// A worker thread of the finite-element analysis (fepool.ts): waits for a new generation in the control block, reads
// the operation of that generation from its message port, and claims chunks of it until none are left. A request to
// collect garbage may come before the operation.
import { receiveMessageOnPort, workerData } from "node:worker_threads";
import { C, COLLECT, fullGc, Worktable } from "./fepool.ts";
import type { Task } from "./fepool.ts";

const ctrl: Int32Array = workerData.ctrl;
const port = workerData.port;
const table = new Worktable();
let seen = 0;
for (;;) {
  Atomics.wait(ctrl, C.gen, seen);
  const gen = Atomics.load(ctrl, C.gen);
  // The messages of operations this thread slept through are passed over.
  let task: Task | null = null;
  while (!task) {
    const m = receiveMessageOnPort(port);
    if (!m) {
      if (Atomics.load(ctrl, C.gen) !== gen) break;
      Atomics.wait(ctrl, C.gen, gen, 1);
      continue;
    }
    if (m.message === COLLECT) fullGc();
    else if ((m.message as Task).gen === gen) task = m.message as Task;
  }
  seen = gen;
  if (task) {
    table.work(ctrl, task);
    if (table.failure) console.error(`analysis worker: ${table.failure}`);
    table.failure = null;
  }
}
