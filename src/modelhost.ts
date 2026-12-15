// A helper of the scaled model in a process of its own (an Electron utility process), for the desktop app. The
// helpers of a model worker in the browser are workers of the window (modelhelper.ts), and the window and its workers
// draw their script memory from one pool; a window that holds a large assembly leaves that pool too little for
// helpers. A process of its own has a pool of its own. The desktop app hands this process one end of a message
// channel, and the model worker holds the other end (modelpool.ts). The messages and answers are those of
// modelhelper.ts. The process ends when the model worker closes its end of the channel, or goes away.
import { modelHelper } from "./modelhelper.ts";
import { lightenReady } from "./lighten.ts";

const parent: any = (process as any).parentPort;
parent.on("message", (ev: any) => {
  const [port] = ev.ports;
  if (!port) return;
  const run = modelHelper();
  // The messages are handled one after another, in order, once the simplifier has loaded. A port of the desktop app
  // hands over no buffers: each answer is copied.
  let queue: Promise<void> = lightenReady;
  port.on("message", (m: any) => {
    queue = queue.then(() => {
      const r = run(m.data);
      if (r) port.postMessage(r.reply);
    });
  });
  port.on("close", () => process.exit(0));
  port.start();
});
