// Parts by vendor part number: the vendor's page for the part opens in a window of its own, the user downloads the
// STEP file there as on the vendor's site, and the file comes back to Mill. Mill never reads the vendor's pages; the
// user does, so the vendor's own site decides what can be downloaded and how.
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const VENDORS = {
  mcmaster: { name: "McMaster-Carr", page: (pn) => `https://www.mcmaster.com/${encodeURIComponent(pn)}/` },
  thorlabs: { name: "Thorlabs", page: (pn) => `https://www.thorlabs.com/thorproduct.cfm?partnumber=${encodeURIComponent(pn)}` },
};

/** A part number as vendors write them: letters, digits and a few separators, at most 40 characters. */
function partNumberOk(pn) {
  return typeof pn === "string" && /^[A-Za-z0-9][A-Za-z0-9._\-/]{0,39}$/.test(pn.trim());
}

/** The page of a part; MILL_VENDOR_BASE (tests) puts every vendor on a local server. */
function vendorPage(vendor, pn) {
  const v = VENDORS[vendor];
  if (!v || !partNumberOk(pn)) return null;
  const base = process.env.MILL_VENDOR_BASE;
  return base ? `${base.replace(/\/$/, "")}/${vendor}/${encodeURIComponent(pn.trim())}` : v.page(pn.trim());
}

/**
 * The first STEP file inside a zip file, as { name, data }, or null. Reads the central directory, then the one
 * entry, stored or deflated (the two methods vendors use).
 */
function stepFromZip(buf) {
  // The end of central directory record is in the last 64 kB, after any comment.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  for (let k = 0; k < count && at + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLen);
    at += 46 + nameLen + extraLen + commentLen;
    if (!/\.(step|stp)$/i.test(name) || /(^|\/)__MACOSX\//.test(name)) continue;
    if (buf.readUInt32LE(local) !== 0x04034b50) return null;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    if (method === 0) return { name: path.basename(name), data: Buffer.from(raw) };
    if (method === 8) return { name: path.basename(name), data: zlib.inflateRawSync(raw) };
    return null;
  }
  return null;
}

/**
 * Open the vendor's page of a part in a window of its own and wait for a STEP file (or a zip file with one) to be
 * downloaded there. Resolves to { path, name } of the STEP file in `folder`, or null when the window is closed first.
 * The pages keep their own cookies (a partition of their own), apart from Mill.
 */
function openVendorPart({ BrowserWindow, session, parent, folder, vendor, pn, userAgent }) {
  const url = vendorPage(vendor, pn);
  if (!url) return Promise.reject(new Error(`${pn} is not a part number`));
  const ses = session.fromPartition("persist:vendors");
  const win = new BrowserWindow({
    parent,
    width: 1200,
    height: 900,
    title: `${VENDORS[vendor].name} ${pn}`,
    webPreferences: { partition: "persist:vendors", contextIsolation: true, nodeIntegration: false, sandbox: true },
    // Under the desktop tests the window stays out of sight, as the main window does (MILL_HIDDEN in main.cjs).
    ...(process.env.MILL_HIDDEN === "1" ? { show: false, opacity: 0 } : {}),
  });
  if (process.env.MILL_HIDDEN === "1") {
    win.setIgnoreMouseEvents(true);
    win.showInactive();
  }
  // The vendor's site sees an ordinary browser.
  if (userAgent) win.webContents.setUserAgent(userAgent);
  // Pages that open a new window for the download stay in this session.
  win.webContents.setWindowOpenHandler(() => ({ action: "allow", overrideBrowserWindowOptions: { parent: win, webPreferences: { partition: "persist:vendors", sandbox: true }, ...(process.env.MILL_HIDDEN === "1" ? { opacity: 0 } : {}) } }));
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      ses.removeListener("will-download", onDownload);
      if (!win.isDestroyed()) win.close();
      resolve(v);
    };
    const onDownload = (_ev, item) => {
      const name = item.getFilename();
      fs.mkdirSync(folder, { recursive: true });
      const target = path.join(folder, name);
      item.setSavePath(target);
      item.once("done", (_e, state) => {
        if (state !== "completed") return;
        try {
          if (/\.(step|stp)$/i.test(name)) return finish({ path: target, name });
          const head = Buffer.alloc(4);
          const fd = fs.openSync(target, "r");
          fs.readSync(fd, head, 0, 4, 0);
          fs.closeSync(fd);
          if (head.readUInt32LE(0) === 0x04034b50) {
            const got = stepFromZip(fs.readFileSync(target));
            if (got) {
              const out = path.join(folder, got.name);
              fs.writeFileSync(out, got.data);
              return finish({ path: out, name: got.name });
            }
          }
          // Not a STEP file: the window stays open for another try.
          win.setTitle(`${name} is not a STEP file. Download the STEP file of the part`);
        } catch (err) {
          win.setTitle(String(err.message || err));
        }
      });
    };
    ses.on("will-download", onDownload);
    win.on("closed", () => finish(null));
    win.loadURL(url);
  });
}

module.exports = { VENDORS, partNumberOk, vendorPage, stepFromZip, openVendorPart };
