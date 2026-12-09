// Mill desktop shell: a native window, menus and file dialogs around the web app in dist/.
const { app, BrowserWindow, Menu, dialog, ipcMain, protocol, net, session, shell, screen, utilityProcess, MessageChannelMain } = require("electron");
const { isShared, readShared, writeShared } = require("./shared-copy.cjs");
const { openVendorPart } = require("./vendors.cjs");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");

const DIST = path.join(__dirname, "..", "dist");
const DEV_URL = process.env.MILL_DEV_URL || "";
let win = null;
let pendingOpen = null; // file passed on the command line or by double-click before the window exists

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

function send(command, arg) {
  if (win && !win.isDestroyed()) win.webContents.send("mill:command", command, arg);
}

/** Put a part or assembly under File > Open Recent. Files in the temporary folder (tests, scratch saves) are left out. */
function remember(file) {
  try {
    const os = require("node:os");
    const real = fs.realpathSync(file);
    const tmp = fs.realpathSync(os.tmpdir());
    if (real.startsWith(tmp) || real.startsWith("/tmp/") || real.startsWith("/private/tmp/")) return;
    if (/\.(mill|millasm|step|stp|sldprt)$/i.test(real)) app.addRecentDocument(real);
  } catch {
    /* a file that cannot be resolved is not remembered */
  }
}

// A file is handed to the window as one text, and a text holds at most 536,870,888 characters (a limit of the
// JavaScript engine). A larger file is turned away with the reason.
const LARGEST_FILE = 536870888;
// A STEP file at least this large is read from disk by the kernel (the window gets the path alone), and the geometry
// of the parts goes to the geometry cache. Such a file can be of any size. (Tests set a lower size.)
const LARGE_STEP = (Number(process.env.MILL_LARGE_STEP_MB) || 50) * 1e6;
function openPath(file) {
  try {
    // A copy for sharing: the geometry inside goes to the cache, and the assembly opens with no file behind the
    // tab, so that Save asks where to save and the copy itself stays whole.
    if (/\.millasm$/i.test(file) && isShared(file)) {
      remember(file);
      return void readShared(file, geometryCache())
        .then((text) => send("open-document", { path: null, name: path.basename(file), text }))
        .catch((err) => dialog.showErrorBox("Could not open the file", String(err.message || err)));
    }
    const size = fs.statSync(file).size;
    // A SolidWorks part goes to the window as its bytes, which the window turns into STEP text.
    if (/\.sldprt$/i.test(file) && size <= LARGEST_FILE) {
      send("open-document", { path: null, name: path.basename(file), text: null, bytes: fs.readFileSync(file) });
      remember(file);
      return;
    }
    if (/\.(step|stp)$/i.test(file) && size >= LARGE_STEP) {
      send("open-document", { path: file, name: path.basename(file), text: null, size });
      remember(file);
      return;
    }
    if (size > LARGEST_FILE) {
      const gb = size / 1e9;
      return void dialog.showMessageBox(win, {
        type: "info",
        message: `${path.basename(file)} is too large to open`,
        detail: `The file is ${gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(size / 1e6)} MB`}. Mill opens parts and assemblies up to about 500 MB. STEP files have no such limit.`,
      });
    }
    const text = fs.readFileSync(file, "utf8");
    send("open-document", { path: file, name: path.basename(file), text });
    remember(file);
  } catch (err) {
    dialog.showErrorBox("Could not open the file", String(err.message || err));
  }
}

async function chooseAndOpen() {
  const r = await dialog.showOpenDialog(win, {
    title: "Open part",
    properties: ["openFile"],
    filters: [
      { name: "Parts, assemblies, STEP files and drawings", extensions: ["mill", "millasm", "json", "step", "stp", "sldprt", "dxf", "svg"] },
    ],
  });
  if (!r.canceled && r.filePaths[0]) openPath(r.filePaths[0]);
}

// The Export menu lists the exports of the part or of the assembly in view. The window reports which list applies and
// which exports can be made now (a DXF of a face needs a selected flat face, for example); the menu is built again
// when the report changes. Until the first report, the part list shows with every entry on.
let exportState = { assembly: false, on: null, check: false, com: false, match: false, part: false };
// The units checked under View > Units, kept for a menu built again.
let menuUnits = "mm";
const PART_EXPORTS = [
  ["For 3D Printing…", "print"], ["Picture PNG…", "png"], ["Movie…", "movie"], null,
  ["STEP…", "step"], ["STL…", "stl"], ["3MF…", "3mf"], ["OBJ…", "obj"], ["GLB…", "glb"], ["PLY…", "ply"], null,
  ["DXF of Selected Face…", "dxf-face"], ["DXF of Selected Profile…", "dxf-sketch"], null,
  ["DXF Top View…", "dxf-top"], ["DXF Front View…", "dxf-front"], ["DXF Right View…", "dxf-right"], null,
  ["Drawing…", "drawing"], ["Flat Pattern…", "flat"],
];
const ASSEMBLY_EXPORTS = [
  ["For 3D Printing…", "print"], ["Picture PNG…", "png"], ["Movie…", "movie"], null,
  ["STEP…", "step"], ["GLB…", "glb"], null,
  ["Drawing PDF…", "drawing-pdf"], ["Drawing DXF…", "drawing-dxf"], null,
  ["Parts List CSV…", "bom"],
];

function buildMenu() {
  const isMac = process.platform === "darwin";
  const cmd = (label, command, accelerator, arg) => ({ label, accelerator, click: () => send(command, arg) });
  const exportItems = (exportState.assembly ? ASSEMBLY_EXPORTS : PART_EXPORTS).map((e) =>
    e ? { label: e[0], enabled: !exportState.on || exportState.on.includes(e[1]), click: () => send("export", e[1]) } : { type: "separator" },
  );
  const template = [
    ...(isMac ? [{ role: "appMenu" }] : []),
    {
      label: "File",
      submenu: [
        cmd("New Part", "new", "CmdOrCtrl+N"),
        cmd("New Assembly", "new-assembly", "Shift+CmdOrCtrl+N"),
        { label: "Open…", accelerator: "CmdOrCtrl+O", click: chooseAndOpen },
        { label: "Open Recent", role: "recentDocuments", submenu: [{ label: "Clear Menu", role: "clearRecentDocuments" }] },
        cmd("Reopen Last Session", "last-session"),
        { type: "separator" },
        cmd("Materials from Parts List…", "parts-list-materials"),
        { type: "separator" },
        cmd("Close Tab", "close-tab", "CmdOrCtrl+W"),
        { type: "separator" },
        cmd("Save", "save", "CmdOrCtrl+S"),
        cmd("Save As…", "save-as", "Shift+CmdOrCtrl+S"),
        cmd("Save a Copy for Sharing…", "save-shared"),
        ...(isMac ? [] : [{ type: "separator" }, { role: "quit" }]),
      ],
    },
    {
      label: "Edit",
      submenu: [
        cmd("Undo", "undo", "CmdOrCtrl+Z"),
        cmd("Redo", "redo", "Shift+CmdOrCtrl+Z"),
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        // The view buttons and keys turn the view, and switch the render and its shadow.
        cmd("Show or Hide Hardware", "view", "CmdOrCtrl+Shift+H", "hardware"),
        cmd("Parameters", "view", undefined, "params"),
        { type: "separator" },
        { label: "Units", submenu: [
          { id: "units-mm", label: "Millimeters", type: "radio", checked: menuUnits !== "in", click: () => send("units", "mm") },
          { id: "units-in", label: "Inches", type: "radio", checked: menuUnits === "in", click: () => send("units", "in") },
        ] },
        // macOS adds Enter Full Screen to a menu named View by itself; elsewhere the entry is ours.
        ...(isMac ? [] : [{ type: "separator" }, { role: "togglefullscreen" }]),
      ],
    },
    // Menus of the application's own go between View and Window, as on other Mac programs.
    {
      label: "Tools",
      submenu: [
        { label: "Draft", enabled: exportState.part, click: () => send("draft") },
        { label: "Move/Copy", enabled: exportState.part, click: () => send("move") },
        { type: "separator" },
        { label: "Check Overlaps", enabled: exportState.check, click: () => send("check") },
        { label: "Check Clearance", enabled: exportState.check, click: () => send("clearance") },
        { label: "Check Hole Alignment", enabled: exportState.check, click: () => send("holes") },
        { type: "separator" },
        { label: "Match Holes", enabled: exportState.match, click: () => send("match-holes") },
        { type: "separator" },
        { label: "Show Center of Mass", type: "checkbox", checked: exportState.com, enabled: exportState.assembly, click: () => send("com") },
      ],
    },
    { label: "Export", submenu: exportItems },
    // Not the stock window menu: its Close Window would take Cmd+W, which closes a tab here.
    { label: "Window", submenu: [{ role: "minimize" }, { role: "zoom" }, ...(isMac ? [{ type: "separator" }, { role: "front" }] : []), { type: "separator" }, cmd("Help", "help"), cmd("Quick Tutorial", "tutorial")] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- the native geometry kernel ----------
// The kernel (OpenCASCADE as a native add-on) runs in a utility process of its own, so that heavy geometry never
// blocks the window and has the memory of the machine, not of a browser tab. The window gets one end of a
// message channel to the kernel. If the add-on is missing or will not load, the window is told so and uses the
// WebAssembly kernel that is built into the page.
let kernelHost = null;
// Names of the tabs with changes that are not saved to a file, as the window last reported them.
let unsavedTabs = [];
// More kernel processes for the parts of an assembly, which are built side by side. The first process stays the
// one that holds whole assemblies (overlap check, STEP export, drawings).
let kernelHelpers = [];
const HELPERS = Math.max(0, Math.min(6, require("node:os").cpus().length - 3));
function kernelAddonPath() {
  const packed = path.join(process.resourcesPath || "", "millkernel.node");
  const local = path.join(__dirname, "..", "native", "build", "millkernel.node");
  return fs.existsSync(packed) ? packed : fs.existsSync(local) ? local : null;
}
/** The geometry cache (src/geomcache.ts): parts of large STEP files and the builds of parts for display. */
function geometryCache() {
  return process.env.MILL_CACHE_DIR || path.join(app.getPath("userData"), "geometry");
}

// The builds kept for display can be made again at any time: the least recently used go once the folder passes 4 GB.
// (The parts of STEP files stay: an assembly saved with references to them needs them, or the STEP file.)
function trimMeshCache(limit = 4e9) {
  try {
    const dir = path.join(geometryCache(), "meshes");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".bin")).map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return { file: path.join(dir, f), size: st.size, used: st.mtimeMs };
    });
    let total = files.reduce((a, f) => a + f.size, 0);
    for (const f of files.sort((a, b) => a.used - b.used)) {
      if (total <= limit) break;
      fs.rmSync(f.file, { force: true });
      total -= f.size;
    }
  } catch {
    // no cache yet
  }
}

function startKernelHost(helper = false, once = false) {
  const addon = process.env.MILL_KERNEL === "wasm" ? null : kernelAddonPath();
  const script = path.join(__dirname, "host", "kernel-host.cjs");
  if (!addon || !fs.existsSync(script)) return null;
  try {
    const child = utilityProcess.fork(script, [], { serviceName: "Mill geometry kernel", stdio: ["ignore", "inherit", "pipe"], env: { ...process.env, MILL_KERNEL_ADDON: addon, MILL_CACHE_DIR: geometryCache(), ...(helper ? { MILL_KERNEL_HELPER: "1" } : {}), ...(once ? { MILL_KERNEL_ONCE: "1" } : {}) } });
    // The last lines the process wrote before a stop, for the message below.
    let last = "";
    child.stderr?.on("data", (d) => {
      process.stderr.write(d);
      last = (last + String(d)).slice(-600);
    });
    child.on("exit", (code) => {
      if (kernelHost !== child) return;
      kernelHost = null;
      // The main kernel stopped: the window is told, so that a window still waiting for the kernel does not wait in vain.
      // A short wait first, for the last words of the process to arrive.
      setTimeout(() => {
        const why = `the kernel process stopped (exit code ${code})${last.trim() ? `: ${last.trim()}` : ""}`;
        for (const w of BrowserWindow.getAllWindows()) {
          try {
            if (!w.isDestroyed()) w.webContents.send("mill:kernel-exit", why);
          } catch {
            // a window that is closing as the app quits
          }
        }
      }, 200);
    });
    return child;
  } catch {
    return null;
  }
}
ipcMain.on("mill:kernel-connect", (ev) => {
  if (!kernelHost) kernelHost = startKernelHost();
  if (!kernelHost) return void ev.sender.postMessage("mill:kernel-port", { native: false });
  kernelHelpers = kernelHelpers.filter((h) => h.pid);
  while (kernelHelpers.length < HELPERS) {
    const h = startKernelHost(true);
    if (!h) break;
    h.on("exit", () => (kernelHelpers = kernelHelpers.filter((q) => q !== h)));
    kernelHelpers.push(h);
  }
  // The first port is the main kernel; the others are the helpers.
  const ports = [kernelHost, ...kernelHelpers].map((host) => {
    const { port1, port2 } = new MessageChannelMain();
    host.postMessage({ type: "port" }, [port1]);
    return port2;
  });
  ev.sender.postMessage("mill:kernel-port", { native: true }, ports);
});
// A kernel process for one long job (a SolidWorks part read as features). The process ends when the window closes
// its port, so the memory of the job goes back to the system, and the main kernel stays free for the part in view.
// The processes of one job, by window and tag, so that a job past its time limit can be ended.
const onceHosts = new Map();
// A job that runs away with memory is ended before it fills the memory of the machine: a third of the memory, from 4
// to 12 GB. The process is checked every second, from outside, since a process inside one long kernel call cannot
// check itself. A window may ask for a lower limit (the desktop test does), never a higher one.
const ONCE_MEMORY_GB = Math.min(12, Math.max(4, require("node:os").totalmem() / 2 ** 30 / 3));
let onceWatch = null;
function watchOnceMemory() {
  if (onceWatch) return;
  onceWatch = setInterval(() => {
    if (!onceHosts.size) {
      clearInterval(onceWatch);
      onceWatch = null;
      return;
    }
    const kb = new Map(app.getAppMetrics().map((m) => [m.pid, m.memory?.workingSetSize ?? 0]));
    for (const host of onceHosts.values()) {
      if (host.memoryStop || !host.pid) continue;
      if ((kb.get(host.pid) ?? 0) > host.memoryLimit * 2 ** 20) {
        host.memoryStop = host.memoryLimit;
        host.kill();
      }
    }
  }, 1000);
}
ipcMain.on("mill:kernel-once", (ev, tag, memoryGB) => {
  const host = startKernelHost(false, true);
  if (!host) return void ev.sender.postMessage("mill:kernel-once-port", { tag, native: false });
  const key = `${ev.sender.id}:${tag}`;
  host.memoryLimit = typeof memoryGB === "number" && memoryGB > 0 ? Math.min(memoryGB, ONCE_MEMORY_GB) : ONCE_MEMORY_GB;
  onceHosts.set(key, host);
  watchOnceMemory();
  host.on("exit", () => onceHosts.delete(key));
  const { port1, port2 } = new MessageChannelMain();
  host.postMessage({ type: "port" }, [port1]);
  // A process that stops before the answer (a crash in the kernel, for one, or the memory limit): the window is told,
  // so that it does not wait in vain.
  host.on("exit", (code) => {
    try {
      if (!ev.sender.isDestroyed()) ev.sender.send("mill:kernel-once-exit", { tag, code, memory: host.memoryStop });
    } catch {
      // a window that is closing
    }
  });
  ev.sender.postMessage("mill:kernel-once-port", { tag, native: true }, [port2]);
});
ipcMain.on("mill:kernel-once-stop", (ev, tag) => {
  const host = onceHosts.get(`${ev.sender.id}:${tag}`);
  if (host) host.kill();
});

function createWindow() {
  // The window opens wide enough for the tool labels (about 1500 px) where the screen has the room.
  const area = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(area.width, 1600),
    height: Math.min(area.height, 960),
    minWidth: 1000,
    minHeight: 600,
    title: "Mill",
    backgroundColor: "#e9eef6",
    // The Mac window has no title bar: the row of tabs is the bar, with room for the three window buttons.
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 20, y: 15 } } : {}),
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false },
  });
  win.loadURL(DEV_URL || "app://mill/index.html");
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("did-finish-load", () => {
    if (pendingOpen) {
      const f = pendingOpen;
      pendingOpen = null;
      // Give the page a moment to install its command listener.
      setTimeout(() => openPath(f), 300);
    }
  });
  // A window with changes that are not saved to a file asks before closing (the close button, Quit, or a restart).
  win.on("close", (ev) => {
    const n = unsavedTabs.length;
    if (!n) return;
    const names = unsavedTabs.slice(0, 6).join(", ") + (n > 6 ? ` and ${n - 6} more` : "");
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning",
      buttons: ["Cancel", "Close"],
      defaultId: 0,
      cancelId: 0,
      message: "Close Mill with unsaved changes?",
      detail: n === 1 ? `${names} has changes that are not saved to a file.` : `${n} tabs have changes that are not saved to a file: ${names}.`,
    });
    if (choice === 0) ev.preventDefault();
  });
  win.on("closed", () => {
    win = null;
    unsavedTabs = [];
  });
}

ipcMain.handle("mill:save", async (_ev, { defaultName, data, filters, filePath }) => {
  let target = filePath;
  if (!target) {
    const r = await dialog.showSaveDialog(win, { title: "Save", defaultPath: defaultName, filters });
    if (r.canceled || !r.filePath) return null;
    target = r.filePath;
  }
  fs.writeFileSync(target, typeof data === "string" ? data : Buffer.from(data));
  // Parts and assemblies saved here show up under File > Open Recent (and in the Dock menu).
  if (/\.(mill|millasm)$/i.test(target)) remember(target);
  return target;
});

// Linked part files of an assembly: the text of a part or STEP file, or null if the file is gone or too large.
ipcMain.handle("mill:read", async (_ev, filePath) => {
  try {
    if (typeof filePath !== "string" || !/\.(mill|json|step|stp)$/i.test(filePath)) return null;
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size > 1.5e9) return null;
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
});

// A copy of an assembly for sharing, with the geometry of the parts inside (shared-copy.cjs): the path and the size, or null.
ipcMain.handle("mill:save-shared", async (_ev, { defaultName, text, refs }) => {
  const r = await dialog.showSaveDialog(win, { title: "Save a Copy for Sharing", defaultPath: defaultName, filters: [{ name: "Mill assembly", extensions: ["millasm"] }] });
  if (r.canceled || !r.filePath) return null;
  const bytes = await writeShared(r.filePath, String(text), Array.isArray(refs) ? refs.map(String) : [], geometryCache());
  return { path: r.filePath, bytes };
});

// A file the window was given (dropped, or chosen in the page), opened as File > Open would open the file.
ipcMain.on("mill:open-path", (_ev, file) => {
  if (typeof file === "string" && /\.(mill|millasm|json|step|stp|sldprt|dxf|svg)$/i.test(file) && fs.existsSync(file)) openPath(file);
});

// A part by vendor part number: the vendor's page opens in a window of its own, and the STEP file downloaded there
// comes back as { path, name }, or null when the window is closed first. Downloads go to Documents/Mill/Downloads,
// the folder the Claude box uses too (MILL_VENDOR_DOWNLOADS moves it, for the tests).
let vendorOpen = null;
ipcMain.handle("mill:vendor-part", async (_ev, { vendor, pn }) => {
  if (vendorOpen) return { busy: true };
  const folder = process.env.MILL_VENDOR_DOWNLOADS || path.join(app.getPath("documents"), "Mill", "Downloads");
  const userAgent = app.userAgentFallback.replace(/ (Electron|Mill)\/\S+/gi, "");
  try {
    vendorOpen = openVendorPart({ BrowserWindow, session, parent: win, folder, vendor: String(vendor), pn: String(pn), userAgent });
    return await vendorOpen;
  } finally {
    vendorOpen = null;
  }
});

// A STEP file the user picks (the source of parts whose geometry must be read again): the path, or null.
ipcMain.handle("mill:choose-step", async (_ev, title) => {
  const r = await dialog.showOpenDialog(win, { title: String(title || "Find the STEP file"), properties: ["openFile"], filters: [{ name: "STEP files", extensions: ["step", "stp"] }] });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});

ipcMain.on("mill:units", (_ev, u) => {
  menuUnits = u === "in" ? "in" : "mm";
  const item = Menu.getApplicationMenu()?.getMenuItemById(menuUnits === "in" ? "units-in" : "units-mm");
  if (item) item.checked = true;
});

ipcMain.on("mill:export-state", (_ev, st) => {
  exportState = { assembly: !!st?.assembly, on: Array.isArray(st?.on) ? st.on.map(String) : null, check: !!st?.check, com: !!st?.com, match: !!st?.match, part: !!st?.part };
  buildMenu();
});

// ---------- Claude box ----------
// Requests go through the Claude Code command on this Mac, so they use the Claude sign-in already there.

function findClaude() {
  const home = require("node:os").homedir();
  const { execFileSync } = require("node:child_process");
  const tried = [];
  if (process.env.MILL_CLAUDE) tried.push(process.env.MILL_CLAUDE);
  for (const dir of [path.join(home, ".local", "bin"), path.join(home, ".claude", "local"), "/opt/homebrew/bin", "/usr/local/bin"]) tried.push(path.join(dir, "claude"));
  for (const p of tried) if (fs.existsSync(p)) return p;
  // An app started from the Finder has a short PATH: ask the login shell.
  try {
    const out = execFileSync(process.env.SHELL || "/bin/zsh", ["-lc", "command -v claude || which claude"], { encoding: "utf8", timeout: 5000 }).trim().split("\n").pop();
    if (out && fs.existsSync(out)) return out;
  } catch {}
  // The binary that ships inside the Claude Code extension of VS Code (newest version first).
  for (const ext of [".vscode", ".vscode-insiders", ".cursor"]) {
    const root = path.join(home, ext, "extensions");
    if (!fs.existsSync(root)) continue;
    const dirs = fs.readdirSync(root).filter((d) => d.startsWith("anthropic.claude-code-")).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const d of dirs) {
      const p = path.join(root, d, "resources", "native-binary", "claude");
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

// The folder where Claude works and saves what it downloads: Documents/Mill/Downloads.
function claudeFolder() {
  const dir = process.env.MILL_CLAUDE_DIR || path.join(app.getPath("documents"), "Mill", "Downloads");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Mill's skills for Claude Code (electron/claude/skills/<name>/SKILL.md) go into the folder where Claude works, under
// .claude/skills, where Claude Code finds project skills. A skill file still as Mill wrote it takes the version of this
// release; a skill file the user has edited is left as edited (the hash of what Mill wrote sits beside the file).
function placeSkills(cwd) {
  const src = path.join(__dirname, "claude", "skills");
  const hash = (s) => require("node:crypto").createHash("sha256").update(s).digest("hex");
  let names = [];
  try {
    names = fs.readdirSync(src);
  } catch {
    return;
  }
  for (const name of names) {
    try {
      const text = fs.readFileSync(path.join(src, name, "SKILL.md"), "utf8");
      const dir = path.join(cwd, ".claude", "skills", name);
      const to = path.join(dir, "SKILL.md");
      const stamp = path.join(dir, ".mill-wrote");
      if (fs.existsSync(to)) {
        const now = fs.readFileSync(to, "utf8");
        const wrote = fs.existsSync(stamp) ? fs.readFileSync(stamp, "utf8").trim() : "";
        if (now === text || hash(now) !== wrote) continue;
      }
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(to, text);
      fs.writeFileSync(stamp, hash(text));
    } catch {
      // A skill that cannot be placed leaves the request as it was.
    }
  }
}

// One short line for the Claude box about a tool Claude is using.
function toolLine(name, input) {
  const i = input || {};
  const base = (p) => String(p || "").split(/[\\/]/).pop();
  const cut = (t, n = 70) => {
    const s = String(t || "").replace(/\s+/g, " ").trim();
    return s.length > n ? `${s.slice(0, n - 1)}…` : s;
  };
  const host = (u) => {
    try {
      return new URL(u).host;
    } catch {
      return cut(u, 40);
    }
  };
  switch (name) {
    case "WebFetch":
      return `Reading ${host(i.url)}`;
    case "WebSearch":
      return `Searching the web for ${cut(i.query, 50)}`;
    case "Bash":
      return i.description ? cut(i.description) : `Running ${cut(i.command, 50)}`;
    case "Read":
      return `Reading ${base(i.file_path)}`;
    case "Write":
    case "Edit":
      return `Writing ${base(i.file_path)}`;
    case "Glob":
    case "Grep":
      return "Looking through files";
    case "Agent":
    case "Task":
      return i.description ? cut(i.description) : "Working on a part of the request";
    default:
      return `Using ${cut(String(name).replace(/^mcp__.*__/, "").replace(/_/g, " "), 40)}`;
  }
}

// The Claude Code process of the request in progress, for Stop.
let claudeChild = null;

ipcMain.handle("mill:claude", (ev, { system, prompt }) => {
  const bin = findClaude();
  if (!bin) return { error: "Claude Code was not found on this Mac. Install Claude Code and sign in, then try again." };
  const { spawn } = require("node:child_process");
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    // Claude Code with its tools, the settings and MCP servers of the user, and no permission prompts (no one is
    // there to answer a prompt). Mill's instructions follow the instructions of Claude Code. No saved session.
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--append-system-prompt", system, "--permission-mode", "bypassPermissions", "--no-session-persistence"];
    let buf = "";
    let err = "";
    let last = null;
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (claudeChild === child) claudeChild = null;
      resolve(v);
    };
    let cwd;
    try {
      cwd = claudeFolder();
    } catch {
      cwd = app.getPath("temp");
    }
    placeSkills(cwd);
    const child = spawn(bin, args, { env, cwd });
    claudeChild = child;
    const timer = setTimeout(() => {
      child.kill();
      finish({ error: "Claude did not answer within 30 minutes." });
    }, 1800000);
    // One JSON event per line: tool uses go to the box as they happen; the result event holds the answer.
    const line = (l) => {
      if (!l.trim()) return;
      let j;
      try {
        j = JSON.parse(l);
      } catch {
        return;
      }
      if (j.type === "result") last = j;
      else if (j.type === "assistant" && Array.isArray(j.message?.content)) {
        for (const c of j.message.content) if (c.type === "tool_use" && !ev.sender.isDestroyed()) ev.sender.send("mill:claude-step", toolLine(c.name, c.input));
      }
    };
    child.stdout.on("data", (d) => {
      buf += d;
      const lines = buf.split("\n");
      buf = lines.pop();
      lines.forEach(line);
    });
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => finish({ error: `Claude Code could not start: ${e.message}` }));
    child.on("close", (code, signal) => {
      line(buf);
      if (child.stopped) return finish({ error: "Stopped." });
      if (last) {
        if (last.is_error) finish({ error: String(last.result || "Claude returned an error.") });
        else finish({ text: String(last.result ?? "") });
      } else finish({ error: (err || "Claude Code gave no answer.").trim().slice(0, 400) });
    });
    child.stdin.end(prompt);
  });
});

// A request still running when Mill quits stops with Mill.
app.on("will-quit", () => claudeChild?.kill());

// Stop the request in progress.
ipcMain.handle("mill:claude-stop", () => {
  if (!claudeChild) return false;
  claudeChild.stopped = true;
  claudeChild.kill();
  return true;
});

ipcMain.handle("mill:set-title", (_ev, { title, filePath, edited, unsaved }) => {
  if (!win) return;
  // The names of the tabs with changes that are not saved to a file, for the question asked when the window closes.
  unsavedTabs = Array.isArray(unsaved) ? unsaved.map(String).slice(0, 50) : [];
  win.setTitle(title);
  if (process.platform === "darwin") {
    win.setRepresentedFilename(filePath || "");
    win.setDocumentEdited(!!edited);
  }
});

app.on("open-file", (ev, file) => {
  ev.preventDefault();
  if (win) openPath(file);
  else pendingOpen = file;
});

app.whenReady().then(() => {
  setTimeout(() => trimMeshCache(), 20000); // after the start, out of the way of the first window
  protocol.handle("app", (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === "/" || rel === "") rel = "/index.html";
    const file = path.normalize(path.join(DIST, rel));
    if (!file.startsWith(DIST)) return new Response("Forbidden", { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  const arg = process.argv.slice(1).find((a) => /\.(mill|json|step|stp|sldprt)$/i.test(a) && fs.existsSync(a));
  if (arg) pendingOpen = path.resolve(arg);
  buildMenu();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
