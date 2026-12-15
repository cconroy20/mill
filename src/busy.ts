// The task under way, under the view (#busy): its name with dots that count up, so that a wait of more than a second
// does not look like a program that has stopped. The kernel reports its own requests (Kernel.onBusy); other work that
// can take a while (the SolidWorks converter, for one) goes through busyWhile. A message of the work under way (a
// toast with dots of its own, "Built 12 of 40 parts") takes the place of the task: one message shows, not two. A note
// of work in a panel or on a button ("Updating the preview") does the same, through the style sheet.
import { BUSY_AFTER_MS } from "./kernel.ts";

let kernelTask: string | null = null;
let covered = false;
const tasks = new Map<number, { task: string; t: number }>();
let seq = 0;

function paint(): void {
  const el = document.getElementById("busy");
  if (!el) return;
  const now = performance.now();
  let mine: { task: string; t: number } | null = null;
  for (const q of tasks.values()) if (now - q.t > BUSY_AFTER_MS && (!mine || q.t < mine.t)) mine = q;
  const task = kernelTask ?? mine?.task ?? null;
  if (task) el.querySelector(".dots")!.textContent = task;
  el.classList.toggle("show", !!task && !covered);
}

/** Whether a message of the work under way is shown, in place of the task. */
export function busyCovered(on: boolean): void {
  covered = on;
  paint();
}

/** The task of the oldest kernel request that has waited over a second, or null. */
export function busyKernel(task: string | null): void {
  kernelTask = task;
  paint();
}

/** Show `task` while `work` runs, once the work has taken over a second. */
export function busyWhile<T>(task: string, work: Promise<T>): Promise<T> {
  const id = ++seq;
  tasks.set(id, { task, t: performance.now() });
  setTimeout(paint, BUSY_AFTER_MS + 20);
  const end = () => {
    tasks.delete(id);
    paint();
  };
  work.then(end, end);
  return work;
}
