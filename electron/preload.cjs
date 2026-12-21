// Bridge between the Mill web app and the desktop shell.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

// A kernel process that stopped, with the reason, for a window that still waits for the kernel.
ipcRenderer.on("mill:kernel-exit", (ev, why, helper) => window.postMessage({ millKernelExit: true, why, helper: !!helper }, "*"));
// The channel to the native kernel is handed to the page as a message with a port: a port cannot cross the
// bridge as an ordinary value.
ipcRenderer.on("mill:kernel-port", (ev, info) => {
  window.postMessage({ millKernel: true, native: !!(info && info.native) }, "*", ev.ports || []);
});
// The same for a kernel process of one job, and the word that such a process stopped.
ipcRenderer.on("mill:kernel-once-port", (ev, info) => {
  window.postMessage({ millKernelOnce: true, tag: info && info.tag, native: !!(info && info.native) }, "*", ev.ports || []);
});
ipcRenderer.on("mill:kernel-once-exit", (ev, info) => window.postMessage({ millKernelOnceExit: true, tag: info && info.tag, code: info && info.code, memory: info && info.memory }, "*"));
// The ports of the helpers of a scaled model's export, each a process of its own, and the word that a helper stopped.
ipcRenderer.on("mill:model-helper-ports", (ev, info) => window.postMessage({ millModelHelpers: true, tag: info && info.tag }, "*", ev.ports || []));
ipcRenderer.on("mill:model-helper-exit", (ev, info) => window.postMessage({ millModelHelperExit: true, tag: info && info.tag, index: info && info.index, code: info && info.code }, "*"));

contextBridge.exposeInMainWorld("millNative", {
  platform: process.platform,
  // A line for the log of the launch; "ready" marks a window that finished starting.
  log: (kind, text) => ipcRenderer.send("mill:log", String(kind), text === undefined ? undefined : String(text)),
  kernelConnect: () => ipcRenderer.send("mill:kernel-connect"),
  kernelOnce: (tag, memoryGB) => ipcRenderer.send("mill:kernel-once", tag, memoryGB),
  kernelOnceStop: (tag) => ipcRenderer.send("mill:kernel-once-stop", tag),
  modelHelpers: (tag, count) => ipcRenderer.send("mill:model-helpers", tag, count),
  save: (opts) => ipcRenderer.invoke("mill:save", opts),
  setTitle: (opts) => ipcRenderer.invoke("mill:set-title", opts),
  setUnits: (u) => ipcRenderer.send("mill:units", u),
  setIdentifyHoles: (on) => ipcRenderer.send("mill:identify-holes", !!on),
  setMiddleRolls: (on) => ipcRenderer.send("mill:middle-rolls", !!on),
  setExportState: (st) => ipcRenderer.send("mill:export-state", st),
  claude: (opts) => ipcRenderer.invoke("mill:claude", opts),
  claudeStop: () => ipcRenderer.invoke("mill:claude-stop"),
  // A short line about each tool Claude uses while a request runs.
  onClaudeStep: (fn) => ipcRenderer.on("mill:claude-step", (_ev, text) => fn(String(text))),
  read: (path) => ipcRenderer.invoke("mill:read", path),
  // The part files of a SolidWorks assembly, looked for by name beside it: a path or null for each name.
  findParts: (asmPath, names) => ipcRenderer.invoke("mill:find-parts", asmPath, names),
  readPart: (path) => ipcRenderer.invoke("mill:read-part", path),
  chooseStep: (title) => ipcRenderer.invoke("mill:choose-step", title),
  // The vendor's page of a part opens; the STEP file downloaded there comes back as { path, name }, or null.
  vendorPart: (vendor, pn) => ipcRenderer.invoke("mill:vendor-part", { vendor, pn }),
  saveShared: (opts) => ipcRenderer.invoke("mill:save-shared", opts),
  openPath: (path) => ipcRenderer.send("mill:open-path", path),
  pathOf: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  // A question in a message box of the system: the index of the button pressed.
  ask: (opts) => ipcRenderer.invoke("mill:ask", opts),
  // The tabs are saved after Save in the question asked as the window closed: the window closes.
  closeSaved: () => ipcRenderer.send("mill:close-saved"),
  onCommand: (fn) => ipcRenderer.on("mill:command", (_ev, command, arg) => fn(command, arg)),
});
