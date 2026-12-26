// Mill desktop shell: a native window, menus and file dialogs around the web app in dist/.
const { app, BrowserWindow, Menu, crashReporter, dialog, ipcMain, protocol, net, session, shell, screen, utilityProcess, MessageChannelMain } = require("electron");

// Under the desktop tests (MILL_HIDDEN=1) the app runs out of sight: no Dock icon, and a window that draws as usual
// but is transparent, takes no clicks and never comes to the front. Drawing in it goes on as in a window in view.
const HIDDEN = process.env.MILL_HIDDEN === "1";
if (HIDDEN) {
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
}
const { isShared, readShared, writeShared } = require("./shared-copy.cjs");
const { openVendorPart } = require("./vendors.cjs");
const applog = require("./applog.cjs");
const updates = require("./updates.cjs");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { pathToFileURL } = require("node:url");

// ---------- the log of the launch (applog.cjs) ----------
// The folder of the logs: the system's folder for the logs of programs (~/Library/Logs/Mill on a Mac, the folder
// AppData/Roaming/Mill/logs on Windows), or, for a launch with a profile folder of its own (the tests), a folder in
// that profile. Crash reports go in a folder inside it, so that one folder holds what a tester sends.
function logFolder() {
  if (process.env.MILL_LOG_DIR) return process.env.MILL_LOG_DIR;
  if (app.commandLine.hasSwitch("user-data-dir")) return path.join(app.getPath("userData"), "logs");
  try {
    return app.getPath("logs");
  } catch {
    return path.join(app.getPath("userData"), "logs");
  }
}
const started = Date.now();
const earlier = applog.open(logFolder());
try {
  if (applog.dir) app.setPath("crashDumps", path.join(applog.dir, "crashes"));
  crashReporter.start({ uploadToServer: false });
} catch (err) {
  applog.line("main", `crash reports are off: ${err.message || err}`);
}
{
  const system = process.platform === "darwin" ? `macOS ${process.getSystemVersion()}` : process.platform === "win32" ? `Windows ${process.getSystemVersion()}` : `${process.platform} ${os.release()}`;
  const cpus = os.cpus();
  applog.line("main", `Mill ${app.getVersion()} starting${app.isPackaged ? "" : " from the source folder"}`);
  applog.line("main", `${system} on ${process.arch}: ${cpus.length} cores (${cpus[0]?.model?.trim() ?? "unknown"}), ${Math.round(os.totalmem() / 2 ** 30)} GB of memory`);
  applog.line("main", `Electron ${process.versions.electron}, Chromium ${process.versions.chrome}, Node ${process.versions.node}`);
  if (earlier.unfinished) applog.line("main", `the last launch did not finish starting (its log: ${earlier.unfinished})`);
  if (earlier.ended) applog.line("main", `the last launch stopped without quitting, in a crash or a forced quit (its log: ${earlier.ended})`);
  if (earlier.since && applog.dir) {
    const dumps = applog.crashesSince(path.join(applog.dir, "crashes"), earlier.since);
    if (dumps.length) applog.line("main", `crash reports since then, in the folder crashes: ${dumps.join(", ")}`);
  }
}
// Errors that nothing caught in this process: written to the log, then shown, as Electron would show them.
process.on("uncaughtException", (err) => {
  applog.line("main", `error not caught: ${err?.stack || err}`);
  try {
    dialog.showErrorBox("A JavaScript error occurred in Mill", `${err?.stack || err}${applog.dir ? `\n\nThe log of this launch is in ${applog.dir}.` : ""}`);
  } catch {
    // no dialog before the app is ready on some systems
  }
});
process.on("unhandledRejection", (why) => applog.line("main", `promise rejected and not caught: ${why?.stack || why}`));
// Processes that stop as Mill quits are not news.
let quitting = false;
app.on("before-quit", () => (quitting = true));
app.on("child-process-gone", (_ev, d) => {
  if (quitting || d.reason === "clean-exit") return;
  applog.line("main", `a ${d.type} process stopped: ${d.reason}, exit code ${d.exitCode}${d.serviceName || d.name ? ` (${d.serviceName || d.name})` : ""}`);
});
// The window says when it is ready (after the first build) and which kernel it uses.
ipcMain.on("mill:log", (_ev, kind, text) => {
  if (kind === "ready") {
    applog.ready();
    applog.line("window", `ready, ${((Date.now() - started) / 1000).toFixed(1)} s after the start`);
  } else applog.line("window", String(text ?? "").slice(0, 4000));
});
app.on("will-quit", () => {
  applog.line("main", "quit");
  applog.quit();
});

const DIST = path.join(__dirname, "..", "dist");
const DEV_URL = process.env.MILL_DEV_URL || "";
let win = null;
/** The kinds of file that Open takes, and that the app opens when one is named on the command line. */
const OPEN_EXTENSIONS = ["mill", "millasm", "json", "step", "stp", "igs", "iges", "sldprt", "sldasm", "dxf", "svg"];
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
    if (/\.(mill|millasm|step|stp|igs|iges|sldprt|sldasm)$/i.test(real)) app.addRecentDocument(real);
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
    // A SolidWorks part goes to the window as its bytes, which the window turns into STEP text. A SolidWorks
    // assembly goes as its bytes and its path: the window asks for the part files beside it (mill:find-parts).
    if (/\.(sldprt|sldasm)$/i.test(file) && size <= LARGEST_FILE) {
      const asm = /\.sldasm$/i.test(file);
      send("open-document", { path: asm ? file : null, name: path.basename(file), text: null, bytes: fs.readFileSync(file) });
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
      { name: "Parts, assemblies, STEP and IGES files and drawings", extensions: OPEN_EXTENSIONS },
    ],
  });
  if (!r.canceled && r.filePaths[0]) openPath(r.filePaths[0]);
}

// File > Open DXF as 2D Design: the shapes come in with the layers of the file.
async function chooseDxf() {
  const r = await dialog.showOpenDialog(win, { title: `Open DXF as ${TWOD_NAME}`, properties: ["openFile"], filters: [{ name: "DXF drawings", extensions: ["dxf"] }] });
  if (r.canceled || !r.filePaths[0]) return;
  try {
    send("open-document", { path: null, name: path.basename(r.filePaths[0]), text: fs.readFileSync(r.filePaths[0], "utf8"), twod: true });
  } catch (err) {
    dialog.showErrorBox("Could not open the file", String(err.message || err));
  }
}

// The Export menu lists the exports of the part or of the assembly in view. The window reports which list applies and
// which exports can be made now (a DXF of a face needs a selected flat face, for example); the menu is built again
// when the report changes. Until the first report, the part list shows with every entry on.
let exportState = { assembly: false, on: null, check: false, com: false, match: false, part: false, twod: false };
// What the 2D design is called in the menus (src/twod.ts holds the name for the window).
const TWOD_NAME = "2D Design";
// The units checked under View > Units, kept for a menu built again.
let menuUnits = "mm";
// File > Identify Holes on Import, kept for a menu built again; the window reports the saved setting at start.
let menuIdentifyHoles = true;
// View > Middle Button Rolls, kept for a menu built again; the window reports the saved setting at start.
let menuMiddleRolls = false;
// The filter of the material menus (View > Material List). A page that loads starts with all materials listed.
let menuMagnet = "all";
const PART_EXPORTS = [
  ["For 3D Printing…", "print"], ["Picture PNG…", "png"], ["Movie…", "movie"], null,
  ["STEP…", "step"], ["IGES…", "iges"], ["STL…", "stl"], ["3MF…", "3mf"], ["OBJ…", "obj"], ["GLB…", "glb"], ["PLY…", "ply"], null,
  ["DXF of Selected Face…", "dxf-face"], ["DXF of Selected Profile…", "dxf-sketch"], null,
  ["DXF Top View…", "dxf-top"], ["DXF Front View…", "dxf-front"], ["DXF Right View…", "dxf-right"], null,
  ["Drawing…", "drawing"], ["Flat Pattern…", "flat"],
];
// The examples that ship with the app (public/examples): the menu label and the file. src/examples.ts keeps the same list.
const EXAMPLES = [
  ["Motor Bracket (part)", "bracket.mill"],
  ["Crank Engine (assembly)", "engine.millasm"],
];
const TWOD_EXPORTS = [["DXF…", "twod-dxf"], ["SVG…", "twod-svg"], ["PDF…", "twod-pdf"], ["Sheet DXF…", "twod-sheet-dxf"]];
const ASSEMBLY_EXPORTS = [
  ["For 3D Printing…", "print"], ["Picture PNG…", "png"], ["Movie…", "movie"], null,
  ["STEP…", "step"], ["IGES…", "iges"], ["STL…", "stl"], ["3MF…", "3mf"], ["OBJ…", "obj"], ["GLB…", "glb"], null,
  ["Drawing…", "drawing"], null,
  ["Parts List CSV…", "bom"], ["Parts List CSV by Sub-assembly…", "bom-tree"],
];

/** Check for Updates: asks GitHub for the newest release and says whether this copy is behind it. */
let updateCheck = null;
async function checkForUpdates() {
  if (updateCheck) return updateCheck; // a second click while the first check runs waits for that answer
  updateCheck = (async () => {
    const r = await updates.checkForUpdates(app.getVersion(), (url, opts) => net.fetch(url, opts));
    applog.line("main", r.state === "error" ? `update check: ${r.reason}` : `update check: the latest release is ${r.latest}, this is ${r.current}`);
    const m = updates.updateMessage(r);
    const box = { type: r.state === "error" ? "warning" : "info", message: m.message, detail: m.detail, buttons: m.buttons, defaultId: 0, cancelId: m.buttons.length - 1 };
    const { response } = await (win && !win.isDestroyed() ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box));
    if (response === 0 && m.open) shell.openExternal(m.open);
    return r;
  })().finally(() => (updateCheck = null));
  return updateCheck;
}

function buildMenu() {
  const isMac = process.platform === "darwin";
  const updateItem = { id: "check-updates", label: "Check for Updates…", click: () => void checkForUpdates() };
  const cmd = (label, command, accelerator, arg) => ({ label, accelerator, click: () => send(command, arg) });
  const exportItems = (exportState.twod ? TWOD_EXPORTS : exportState.assembly ? ASSEMBLY_EXPORTS : PART_EXPORTS).map((e) =>
    e ? { label: e[0], enabled: !exportState.on || exportState.on.includes(e[1]), click: () => send("export", e[1]) } : { type: "separator" },
  );
  const template = [
    // The stock application menu, with Check for Updates under About as on other Mac programs.
    ...(isMac
      ? [{ role: "appMenu", submenu: [{ role: "about" }, updateItem, { type: "separator" }, cmd("Settings…", "settings", "CmdOrCtrl+,"), { type: "separator" }, { role: "services" }, { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }] }]
      : []),
    {
      label: "File",
      submenu: [
        cmd("New Part", "new", "CmdOrCtrl+N"),
        cmd("New Assembly", "new-assembly", "Shift+CmdOrCtrl+N"),
        cmd(`New ${TWOD_NAME}`, "new-twod", "Alt+CmdOrCtrl+N"),
        { label: "Open…", accelerator: "CmdOrCtrl+O", click: chooseAndOpen },
        { label: `Open DXF as ${TWOD_NAME}…`, click: chooseDxf },
        { label: "Open Recent", role: "recentDocuments", submenu: [{ label: "Clear Menu", role: "clearRecentDocuments" }] },
        { label: "Open Example", submenu: EXAMPLES.map(([label, file]) => cmd(label, "open-example", undefined, file)) },
        cmd("Reopen Last Session", "last-session"),
        { type: "separator" },
        { id: "identify-holes-import", label: "Identify Holes on Import", type: "checkbox", checked: menuIdentifyHoles, click: (item) => { menuIdentifyHoles = item.checked; send("identify-holes-import", item.checked); } },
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
        cmd("Command Palette…", "palette", "CmdOrCtrl+K"),
        { type: "separator" },
        cmd("Show or Hide Hardware", "view", "CmdOrCtrl+Shift+H", "hardware"),
        cmd("Parameters", "view", undefined, "params"),
        { type: "separator" },
        { id: "middle-rolls", label: "Middle Button Rolls", type: "checkbox", checked: menuMiddleRolls, click: (item) => { menuMiddleRolls = item.checked; send("middle-rolls", item.checked); } },
        { type: "separator" },
        { label: "Units", submenu: [
          { id: "units-mm", label: "Millimeters", type: "radio", checked: menuUnits !== "in", click: () => send("units", "mm") },
          { id: "units-in", label: "Inches", type: "radio", checked: menuUnits === "in", click: () => send("units", "in") },
        ] },
        // The material menus of the panels list all materials, or only the magnetic or the nonmagnetic ones.
        { label: "Material List", submenu: [
          { id: "magnet-all", label: "All Materials", type: "radio", checked: menuMagnet === "all", click: () => { menuMagnet = "all"; send("magnet-filter", "all"); } },
          { id: "magnet-magnetic", label: "Magnetic Materials", type: "radio", checked: menuMagnet === "magnetic", click: () => { menuMagnet = "magnetic"; send("magnet-filter", "magnetic"); } },
          { id: "magnet-nonmagnetic", label: "Nonmagnetic Materials", type: "radio", checked: menuMagnet === "nonmagnetic", click: () => { menuMagnet = "nonmagnetic"; send("magnet-filter", "nonmagnetic"); } },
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
        { label: "Combine", enabled: exportState.part, click: () => send("combine") },
        { label: "Delete Bodies", enabled: exportState.part, click: () => send("deletebodies") },
        { label: "Split Body", enabled: exportState.part, click: () => send("splitbody") },
        { label: "Identify Holes", enabled: exportState.part, click: () => send("identify-holes") },
        { label: "Make Part…", enabled: exportState.twod, click: () => send("twod-make-part") },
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
    { label: "Window", submenu: [{ role: "minimize" }, { role: "zoom" }, ...(isMac ? [{ type: "separator" }, { role: "front" }] : []), { type: "separator" }, cmd("Help", "help"), cmd("Quick Tutorial", "tutorial"), cmd("Make a Part", "parttour"), ...(isMac ? [] : [updateItem]), { type: "separator" }, { label: "Show Log Folder", click: () => shell.openPath(applog.dir || app.getPath("userData")) }] },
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
// The page saved the tabs after Save in the question asked as the window closed: the window closes without asking again,
// and a quit that was stopped for the save goes on.
let closeSaved = false;
let quitAfterSave = false;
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

let kernelNoted = false;
/**
 * The stop that the windows are about to be told of. Kernel processes that stop together (a crash of the main kernel
 * and its helpers) make one message, so that a window asks for new kernels once: a second message, arriving while the
 * window waits for the new kernels, would read as a new kernel that failed to start.
 */
let stopNote = null;
function startKernelHost(helper = false, once = false) {
  const addon = process.env.MILL_KERNEL === "wasm" ? null : kernelAddonPath();
  const script = path.join(__dirname, "host", "kernel-host.cjs");
  if (!kernelNoted) {
    kernelNoted = true;
    applog.line("main", process.env.MILL_KERNEL === "wasm" ? "the WebAssembly kernel was asked for (MILL_KERNEL=wasm)" : !addon ? "no native kernel in the app: the window uses the WebAssembly kernel" : !fs.existsSync(script) ? "the program of the kernel process is missing: the window uses the WebAssembly kernel" : `native kernel: ${addon === path.join(process.resourcesPath || "", "millkernel.node") ? "the one in the app" : "the one in the source folder"}`);
  }
  if (!addon || !fs.existsSync(script)) return null;
  try {
    // The output of the kernel comes through pipes. A Windows app opened from the Start menu has no output of its own,
    // and Chromium stops the whole app when asked to pass that missing output on to a child process.
    // A one-job process (an analysis) gives freed large blocks back to the system at once (MallocLargeCache, macOS):
    // the multigrid setup frees gigabytes, which the memory limit below would otherwise go on counting.
    const child = utilityProcess.fork(script, [], { serviceName: "Mill geometry kernel", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, MILL_KERNEL_ADDON: addon, MILL_CACHE_DIR: geometryCache(), ...(helper ? { MILL_KERNEL_HELPER: "1" } : {}), ...(once ? { MILL_KERNEL_ONCE: "1", MallocLargeCache: "0" } : {}) } });
    // The last lines the process wrote before a stop, for the message below.
    let last = "";
    child.stdout?.on("data", (d) => process.stdout.write(d));
    child.stderr?.on("data", (d) => {
      process.stderr.write(d);
      last = (last + String(d)).slice(-600);
    });
    child.on("exit", (code) => {
      if (code && !quitting && !once) applog.line("kernel", `${helper ? "a helper kernel process" : "the kernel process"} stopped, exit code ${code}${last.trim() ? `: ${last.trim()}` : ""}`);
      if (kernelHost === child) kernelHost = null;
      else if (!helper || quitting) return;
      // The main kernel or a helper stopped: the windows are told, so that a window waiting for an answer does not wait
      // in vain, and asks for the kernels again. A short wait first, for the last words of the process to arrive, and
      // for the other processes that stop with it. The message names the main kernel when it is among them.
      const why = () => `${helper ? "a helper kernel process" : "the kernel process"} stopped (exit code ${code})${last.trim() ? `: ${last.trim()}` : ""}`;
      if (stopNote) {
        if (!helper && stopNote.helper) stopNote = { why, helper };
        return;
      }
      stopNote = { why, helper };
      setTimeout(() => {
        const note = stopNote;
        stopNote = null;
        for (const w of BrowserWindow.getAllWindows()) {
          try {
            if (!w.isDestroyed()) w.webContents.send("mill:kernel-exit", note.why(), note.helper);
          } catch {
            // a window that is closing as the app quits
          }
        }
      }, 200);
    });
    return child;
  } catch (err) {
    applog.line("kernel", `the kernel process could not start: ${err?.stack || err}`);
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
// check itself. A window may ask for a lower limit (the desktop test does), or for a higher one up to 80% of the memory
// (the advanced section of the analysis panel, for a large study).
const ONCE_MEMORY_GB = Math.min(12, Math.max(4, require("node:os").totalmem() / 2 ** 30 / 3));
const ONCE_MEMORY_MAX_GB = Math.max(ONCE_MEMORY_GB, 0.8 * require("node:os").totalmem() / 2 ** 30);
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
  host.memoryLimit = typeof memoryGB === "number" && memoryGB > 0 ? Math.min(memoryGB, ONCE_MEMORY_MAX_GB) : ONCE_MEMORY_GB;
  onceHosts.set(key, host);
  watchOnceMemory();
  host.on("exit", () => onceHosts.delete(key));
  const { port1, port2 } = new MessageChannelMain();
  host.postMessage({ type: "port" }, [port1]);
  // A process that stops before the answer (a crash in the kernel, for one, or the memory limit): the window is told,
  // so that it does not wait in vain.
  host.on("exit", (code) => {
    if (host.memoryStop) applog.line("kernel", `a read was stopped at its memory limit of ${host.memoryStop.toFixed(1)} GB`);
    else if (host.stopped) applog.line("kernel", "a read was stopped by the window (its time limit, or Stop)");
    else if (code && !quitting) applog.line("kernel", `the kernel process of a read stopped, exit code ${code}`);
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
  if (!host) return;
  host.stopped = true;
  host.kill();
});
// Helpers of a scaled model's export, each in a process of its own (src/modelhost.ts), so that each has a pool of
// script memory of its own: the workers of a window share the pool of the window. The window hands the ports on to
// the model worker. A helper ends when the worker closes its port, or goes away; a helper that stops before is
// reported to the window by its place among the ports. At most 16, a convention of this program.
ipcMain.on("mill:model-helpers", (ev, tag, count) => {
  const script = path.join(__dirname, "host", "model-host.cjs");
  const n = Math.max(0, Math.min(16, Math.floor(Number(count) || 0)));
  const ports = [];
  if (fs.existsSync(script)) {
    for (let index = 0; index < n; index++) {
      let child;
      try {
        child = utilityProcess.fork(script, [], { serviceName: "Mill model helper", stdio: ["ignore", "pipe", "pipe"] });
      } catch (err) {
        applog.line("main", `a helper of the model could not start: ${err?.stack || err}`);
        break;
      }
      let last = "";
      child.stdout?.on("data", (d) => process.stdout.write(d));
      child.stderr?.on("data", (d) => {
        process.stderr.write(d);
        last = (last + String(d)).slice(-600);
      });
      child.on("exit", (code) => {
        if (!code || quitting) return;
        applog.line("main", `a helper of the model stopped, exit code ${code}${last.trim() ? `: ${last.trim()}` : ""}`);
        try {
          if (!ev.sender.isDestroyed()) ev.sender.send("mill:model-helper-exit", { tag, index, code });
        } catch {
          // a window that is closing
        }
      });
      const { port1, port2 } = new MessageChannelMain();
      child.postMessage({ type: "port" }, [port1]);
      ports.push(port2);
    }
  }
  ev.sender.postMessage("mill:model-helper-ports", { tag }, ports);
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
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, ...(HIDDEN ? { backgroundThrottling: false } : {}) },
    ...(HIDDEN ? { show: false, opacity: 0 } : {}),
  });
  if (HIDDEN) {
    win.setIgnoreMouseEvents(true);
    win.showInactive();
  }
  const wc = win.webContents;
  wc.on("did-finish-load", () => applog.line("window", "page loaded"));
  wc.on("did-fail-load", (_ev, code, desc, _url, mainFrame) => {
    if (mainFrame) applog.line("window", `the page did not load: ${desc} (${code})`);
  });
  wc.on("preload-error", (_ev, _file, err) => applog.line("window", `the bridge to the desktop app did not load: ${err?.stack || err}`));
  wc.on("render-process-gone", (_ev, d) => applog.line("window", `the window process stopped: ${d.reason}, exit code ${d.exitCode}`));
  // Errors in the window's console, uncaught errors among them.
  wc.on("console-message", (ev, level, message, lineNo, source) => {
    const e = ev && ev.level !== undefined ? ev : { level: level === 3 ? "error" : level, message, lineNumber: lineNo, sourceId: source };
    if (e.level === "error") applog.windowError(`${e.message}${e.sourceId ? ` (${e.sourceId}:${e.lineNumber})` : ""}`);
  });
  win.on("unresponsive", () => applog.line("window", "the window stopped responding"));
  win.on("responsive", () => applog.line("window", "the window responds again"));
  win.loadURL(DEV_URL || "app://mill/index.html");
  // The window shows Mill and nothing else: the bridge of preload.cjs (files, Claude) must never serve another page.
  // A link to the web opens in the browser; other kinds of address (file:, a custom scheme) are not opened at all.
  const web = (url) => /^https?:\/\//i.test(url);
  const own = (url) => url.startsWith("app://mill/") || (!!DEV_URL && url.startsWith(DEV_URL));
  wc.on("will-navigate", (ev, legacyUrl) => {
    const url = ev?.url ?? legacyUrl ?? "";
    if (own(url)) return;
    ev.preventDefault();
    if (web(url)) shell.openExternal(url);
  });
  wc.on("will-redirect", (ev, legacyUrl) => {
    if (!own(ev?.url ?? legacyUrl ?? "")) ev.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (web(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("did-finish-load", () => {
    menuMagnet = "all";
    const all = Menu.getApplicationMenu()?.getMenuItemById("magnet-all");
    if (all) all.checked = true;
    if (pendingOpen) {
      const f = pendingOpen;
      pendingOpen = null;
      // Give the page a moment to install its command listener.
      setTimeout(() => openPath(f), 300);
    }
  });
  // A window with changes that are not saved to a file asks before closing (the close button, Quit, or a restart).
  // Save has the page save the tabs one after another; the page then closes the window (mill:close-saved).
  // Discard closes the window. Cancel keeps the window open, and a quit stops.
  win.on("close", (ev) => {
    const n = unsavedTabs.length;
    if (!n || closeSaved) return;
    const names = unsavedTabs.slice(0, 6).join(", ") + (n > 6 ? ` and ${n - 6} more` : "");
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning",
      buttons: ["Save", "Discard", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
      message: "There are unsaved changes.",
      detail: n === 1 ? `${names} has changes that are not saved to a file.` : `${n} tabs have changes that are not saved to a file: ${names}.`,
    });
    if (choice === 1) return;
    ev.preventDefault();
    quitAfterSave = choice === 0 && quitting;
    quitting = false;
    if (choice === 0) win.webContents.send("mill:command", "save-and-close");
  });
  win.on("closed", () => {
    win = null;
    unsavedTabs = [];
    closeSaved = false;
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

// The part files of a SolidWorks assembly. The assembly names each file by the path it had on the computer where it
// was saved, so the files are looked for by name in the folder of the assembly and the folders inside it, without
// regard to case or to how accented letters are written. The answer has a path, or null, for each name.
ipcMain.handle("mill:find-parts", async (_ev, asmPath, names) => {
  if (typeof asmPath !== "string" || !Array.isArray(names) || !/\.sldasm$/i.test(asmPath)) return [];
  const key = (n) => String(n).normalize("NFC").toLowerCase();
  const want = new Map(names.map((n) => [key(n), null]));
  // Breadth first, so that a file beside the assembly comes before a copy deeper down; at most 6 folders deep and
  // 100,000 entries, so that an assembly saved at the top of a disk does not search the whole disk.
  let queue = [path.dirname(asmPath)];
  let seen = 0;
  for (let depth = 0; depth <= 6 && queue.length && seen < 100000; depth++) {
    const next = [];
    for (const dir of queue) {
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        if (++seen > 100000) break;
        if (e.name.startsWith(".")) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) next.push(full);
        else if (want.has(key(e.name)) && want.get(key(e.name)) === null) want.set(key(e.name), full);
      }
    }
    queue = next;
  }
  return names.map((n) => want.get(key(n)) ?? null);
});

// The bytes of a SolidWorks part, by its full path, or null if the file cannot be read.
ipcMain.handle("mill:read-part", async (_ev, filePath) => {
  try {
    if (typeof filePath !== "string" || !/\.sldprt$/i.test(filePath)) return null;
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size > LARGEST_FILE) return null;
    return fs.readFileSync(filePath);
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
  if (typeof file === "string" && /\.(mill|millasm|json|step|stp|igs|iges|sldprt|sldasm|dxf|svg)$/i.test(file) && fs.existsSync(file)) openPath(file);
});

// A part by vendor part number: the vendor's page opens in a window of its own, and the STEP file downloaded there
// comes back as { path, name }, or null when the window is closed first. Downloads go to Documents/Mill/Downloads
// (MILL_VENDOR_DOWNLOADS moves it, for the tests).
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

ipcMain.on("mill:identify-holes", (_ev, on) => {
  menuIdentifyHoles = !!on;
  const item = Menu.getApplicationMenu()?.getMenuItemById("identify-holes-import");
  if (item) item.checked = menuIdentifyHoles;
});

ipcMain.on("mill:middle-rolls", (_ev, on) => {
  menuMiddleRolls = !!on;
  const item = Menu.getApplicationMenu()?.getMenuItemById("middle-rolls");
  if (item) item.checked = menuMiddleRolls;
});

ipcMain.on("mill:export-state", (_ev, st) => {
  exportState = { assembly: !!st?.assembly, on: Array.isArray(st?.on) ? st.on.map(String) : null, check: !!st?.check, com: !!st?.com, match: !!st?.match, part: !!st?.part, twod: !!st?.twod };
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

// The folder where Claude works and saves what it downloads: Claude in Mill's app data folder (on a Mac,
// ~/Library/Application Support/Mill/Claude). The folder is outside Documents because macOS asks the user before an
// app reads Documents and asks again after each new build of an unsigned app.
function claudeFolder() {
  const dir = process.env.MILL_CLAUDE_DIR || path.join(app.getPath("userData"), "Claude");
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
    // Git never looks for a repository above the home folder. Claude Code runs git status when it starts. With a
    // repository at the home folder, git would read the whole home (Desktop, Photos, Music, the data of other apps).
    // macOS asks the user about each of those folders in Mill's name.
    env.GIT_CEILING_DIRECTORIES = [require("node:os").homedir(), env.GIT_CEILING_DIRECTORIES].filter(Boolean).join(":");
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

// A question from the page, as a message box of the system: closing a tab with unsaved changes asks Save, Discard or Cancel.
ipcMain.handle("mill:ask", async (_ev, { message, detail, buttons, defaultId, cancelId }) => {
  if (!win) return cancelId;
  const box = { type: "warning", message: String(message), detail: detail ? String(detail) : undefined, buttons: buttons.map(String), defaultId, cancelId, noLink: true };
  return (await dialog.showMessageBox(win, box)).response;
});

ipcMain.on("mill:close-saved", () => {
  if (!win) return;
  closeSaved = true;
  if (quitAfterSave) app.quit();
  else win.close();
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

/** The file a command line names, if Mill can open it, as a full path. */
const fileOfArgs = (argv, cwd = process.cwd()) => {
  const a = argv.slice(1).find((x) => OPEN_EXTENSIONS.includes(path.extname(x).slice(1).toLowerCase()) && fs.existsSync(path.resolve(cwd, x)));
  return a ? path.resolve(cwd, a) : null;
};

// One Mill at a time in the installed app: on Windows and Linux a second double-click starts the program again
// with the file on its command line, and the running one opens the file. A copy started from the source runs on
// its own, beside an installed one.
const firstInstance = !app.isPackaged || app.requestSingleInstanceLock();
if (!firstInstance) app.quit();
app.on("second-instance", (_ev, argv, cwd) => {
  const file = fileOfArgs(argv, cwd);
  if (file) {
    if (win) openPath(file);
    else pendingOpen = file;
  }
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(() => {
  if (!firstInstance) return; // the running Mill opens the file; this one only quits
  setTimeout(() => trimMeshCache(), 20000); // after the start, out of the way of the first window
  protocol.handle("app", (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === "/" || rel === "") rel = "/index.html";
    const file = path.normalize(path.join(DIST, rel));
    if (!file.startsWith(DIST)) return new Response("Forbidden", { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  // A file named on the command line: how Windows and Linux open a file that is double-clicked.
  const arg = fileOfArgs(process.argv);
  if (arg) pendingOpen = arg;
  buildMenu();
  if (HIDDEN && process.platform === "darwin") app.dock?.hide();
  createWindow();
  // The graphics card by its numbers, and its driver (Windows and Linux give both). The window names the graphics too.
  app.getGPUInfo("basic").then((info) => {
    const d = info?.gpuDevice?.find((x) => x.active) ?? info?.gpuDevice?.[0];
    const hex = (n) => `0x${n.toString(16).padStart(4, "0")}`;
    if (d?.vendorId) applog.line("main", `graphics card: vendor ${hex(d.vendorId)}${d.deviceId ? `, device ${hex(d.deviceId)}` : ""}${d.driverVersion ? `, driver ${d.driverVersion}` : ""}`);
  }).catch(() => {});
  // A launch that never got as far as a ready window: say so once, with the way to the log.
  if (earlier.unfinished) {
    global.millStartNotice = earlier.unfinished;
    dialog.showMessageBox(win, { type: "warning", message: "Mill did not finish starting last time", detail: "The log of that start is in the log folder.", buttons: ["Show Log Folder", "OK"], defaultId: 1, cancelId: 1 })
      .then((r) => r.response === 0 && shell.openPath(applog.dir || app.getPath("userData")))
      .catch(() => {});
  }
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
