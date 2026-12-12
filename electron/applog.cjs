// The log of each launch: the steps of the start, the kernel in use, errors nobody caught, processes that stopped, and
// crashes. One file per launch in the log folder; the last 10 launches are kept. Nothing leaves the machine.
//
// The log names no files: paths and file names become "~" and "<a SLDPRT file>", so that a log can be sent on without
// the names of the files in it. An error message can still quote the name of a feature or a part. The crash reports
// (the crashes folder beside the logs) are memory dumps and are not scrubbed; the README says so.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const KEEP = 10; // launches kept
const LARGEST = 5e6; // bytes in one log, after which lines are dropped
const RENDERER_ERRORS = 200; // errors of the window written in one launch

let dir = null;
let file = null;
let marker = null;
let written = 0;
let full = false;
let windowErrors = 0;
let isReady = false;
const started = Date.now();

const HOME = os.homedir();
const EXT = "mill|millasm|step|stp|sldprt|sldasm|slddrw|json|dxf|svg|stl|3mf|obj|glb|gltf|ply|png|jpe?g|pdf|csv|mp4|mov|webm|zip";
// A path (from "/", "~" or a drive letter, spaces allowed) up to a file name, and a file name standing alone.
const PATH = new RegExp(`(?:~|[A-Za-z]:\\\\|/)[^"'<>|\\r\\n]*?\\.(${EXT})\\b`, "gi");
const FILE = new RegExp(`[^\\s"'()<>|]*\\.(${EXT})\\b`, "gi");

/** The text with the home folder as "~" and each file name, with its path, as its kind. */
function scrub(text) {
  let s = String(text);
  if (HOME) s = s.split(HOME).join("~");
  const kind = (_m, ext) => `<a ${ext.toUpperCase()} file>`;
  return s.replace(PATH, kind).replace(FILE, kind);
}

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

/** One line of the log. The line is written before the call returns, so that it survives a crash right after. */
function line(source, text) {
  if (!file || full) return;
  const body = scrub(text).replace(/\r?\n/g, "\n    ");
  const out = `${stamp()}  ${source.padEnd(6)} ${body}\n`;
  try {
    if (written + out.length > LARGEST) {
      full = true;
      fs.appendFileSync(file, `${stamp()}  main   the log is full; later lines are left out\n`);
      return;
    }
    fs.appendFileSync(file, out);
    written += out.length;
  } catch {
    // a log that cannot be written leaves Mill as it was
  }
}

/** An error of the window (its console), up to a number per launch. */
function windowError(text) {
  if (windowErrors >= RENDERER_ERRORS) return;
  windowErrors++;
  line("window", windowErrors === RENDERER_ERRORS ? `${text}\n(later errors of the window are left out)` : text);
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

/**
 * Opens the log of this launch in `folder`, removes the logs past the last 10, and reads the marks of earlier launches
 * that did not quit: { unfinished, ended } are the logs of a launch that never got ready and of one that stopped later.
 */
function open(folder) {
  dir = folder;
  const earlier = { unfinished: null, ended: null, since: null };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    const name = `mill-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${process.pid}.log`;
    // A launch writes a mark when it starts, notes in the mark when the window is ready, and removes the mark when it
    // quits. A mark left by a process that is gone belongs to a launch that stopped.
    for (const m of fs.readdirSync(dir).filter((f) => /^running-\d+\.json$/.test(f))) {
      const pid = Number(m.match(/\d+/)[0]);
      if (pid === process.pid || alive(pid)) continue;
      try {
        const info = JSON.parse(fs.readFileSync(path.join(dir, m), "utf8"));
        if (info.ready) earlier.ended = info.log;
        else earlier.unfinished = info.log;
        earlier.since = Math.min(earlier.since ?? Infinity, info.started ?? Infinity);
      } catch {
        // an unreadable mark
      }
      fs.rmSync(path.join(dir, m), { force: true });
    }
    const logs = fs.readdirSync(dir).filter((f) => /^mill-.*\.log$/.test(f)).sort();
    for (const old of logs.slice(0, Math.max(0, logs.length - (KEEP - 1)))) fs.rmSync(path.join(dir, old), { force: true });
    file = path.join(dir, name);
    fs.writeFileSync(file, "");
    marker = path.join(dir, `running-${process.pid}.json`);
    fs.writeFileSync(marker, JSON.stringify({ log: name, started, ready: false }));
  } catch {
    file = null;
  }
  return earlier;
}

/** Notes in the mark that the window is ready. */
function ready() {
  isReady = true;
  if (!marker) return;
  try {
    fs.writeFileSync(marker, JSON.stringify({ log: path.basename(file), started, ready: true }));
  } catch {
    // no mark
  }
}

/**
 * Removes the mark: this launch quit. A launch that ran for more than 20 seconds and quit before the window was ready
 * keeps the mark, so that the next launch reports a start that did not finish.
 */
function quit() {
  if (!marker) return;
  if (!isReady && Date.now() - started > 20000) {
    line("main", "quit before the window was ready");
    marker = null;
    return;
  }
  try {
    fs.rmSync(marker, { force: true });
  } catch {
    // no mark
  }
  marker = null;
}

/** Crash reports written since `since` (ms), by file name. */
function crashesSince(folder, since) {
  const out = [];
  const walk = (d) => {
    let names = [];
    try {
      names = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of names) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.dmp$/i.test(e.name)) {
        try {
          if (fs.statSync(p).mtimeMs >= since) out.push(path.relative(folder, p));
        } catch {
          // gone
        }
      }
    }
  };
  walk(folder);
  return out;
}

module.exports = { open, line, windowError, ready, quit, scrub, crashesSince, get dir() { return dir; }, get file() { return file; } };
