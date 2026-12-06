// A copy of an assembly for sharing: one file that holds the assembly and the geometry of its parts.
//
// An assembly read from a large STEP file names the geometry of its parts in the geometry cache of the computer
// (src/geomcache.ts), so the .millasm file alone is not enough on another computer. The copy for sharing carries
// that geometry along. The file is the line "MILL-SHARED 1", a line with the length in bytes of the assembly
// text, the assembly text (the same as in a .millasm file), a line with the length of the list of parts, the
// list (JSON: the name and the size in bytes of each solid), and then the solids one after another, in the binary
// form of the cache. Opened on any computer, the solids go to the cache of that computer and the assembly opens
// as usual. Large files are read and written in pieces: the text of the program never holds the geometry.
const fs = require("node:fs");
const path = require("node:path");

const MAGIC = "MILL-SHARED 1\n";
const PIECE = 16 << 20;

/** The file of a solid in the cache, from its name "<file>/<n>" (see src/geomcache.ts). */
function refFile(cache, ref) {
  const m = /^([0-9a-f]{8,64})\/(\d+)$/.exec(ref);
  if (!m) throw new Error(`${ref} is not the name of a solid in the cache`);
  return path.join(cache, "parts", m[1], `${m[2]}.bin`);
}

/** True if the file is a copy for sharing. */
function isShared(file) {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const head = Buffer.alloc(MAGIC.length);
      fs.readSync(fd, head, 0, head.length, 0);
      return head.toString("latin1") === MAGIC;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

/** Writes the copy for sharing: the assembly text and the solids named in `refs`. Returns the size in bytes. */
async function writeShared(target, text, refs, cache) {
  const files = refs.map((ref) => {
    const file = refFile(cache, ref);
    if (!fs.existsSync(file)) throw new Error(`The geometry of a part (${ref}) is not in the cache of this computer. Open the assembly once so that Mill reads the STEP file again, then save the copy`);
    return { ref, file, bytes: fs.statSync(file).size };
  });
  const body = Buffer.from(text, "utf8");
  const list = Buffer.from(JSON.stringify(files.map((f) => [f.ref, f.bytes])), "utf8");
  const tmp = `${target}.${process.pid}.tmp`;
  const out = await fs.promises.open(tmp, "w");
  try {
    await out.write(Buffer.from(`${MAGIC}${body.length}\n`, "latin1"));
    await out.write(body);
    await out.write(Buffer.from(`\n${list.length}\n`, "latin1"));
    await out.write(list);
    const buf = Buffer.allocUnsafe(PIECE);
    for (const f of files) {
      const src = await fs.promises.open(f.file, "r");
      try {
        for (;;) {
          const { bytesRead } = await src.read(buf, 0, PIECE, null);
          if (!bytesRead) break;
          await out.write(buf, 0, bytesRead);
        }
      } finally {
        await src.close();
      }
    }
  } finally {
    await out.close();
  }
  await fs.promises.rename(tmp, target).catch(async (err) => {
    await fs.promises.rm(tmp, { force: true });
    throw err;
  });
  return fs.statSync(target).size;
}

/** Reads a line of digits at `at`: the number, and where the next line starts. */
async function readNumberLine(fd, at) {
  const buf = Buffer.alloc(24);
  const { bytesRead } = await fd.read(buf, 0, buf.length, at);
  const end = buf.subarray(0, bytesRead).indexOf(10);
  if (end < 1) throw new Error("The file is not a whole copy for sharing");
  const n = Number(buf.toString("latin1", 0, end));
  if (!Number.isFinite(n)) throw new Error("The file is not a whole copy for sharing");
  return { n, next: at + end + 1 };
}

/**
 * Reads a copy for sharing: the solids go to the cache of this computer (a solid already there is kept), and the
 * text of the assembly is returned.
 */
async function readShared(file, cache) {
  const fd = await fs.promises.open(file, "r");
  try {
    const head = await readNumberLine(fd, MAGIC.length);
    const body = Buffer.alloc(head.n);
    await fd.read(body, 0, head.n, head.next);
    const listHead = await readNumberLine(fd, head.next + head.n + 1);
    const listBuf = Buffer.alloc(listHead.n);
    await fd.read(listBuf, 0, listHead.n, listHead.next);
    const list = JSON.parse(listBuf.toString("utf8"));
    let at = listHead.next + listHead.n;
    const buf = Buffer.allocUnsafe(PIECE);
    for (const [ref, bytes] of list) {
      const target = refFile(cache, ref);
      if (!fs.existsSync(target)) {
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        const tmp = `${target}.${process.pid}.tmp`;
        const out = await fs.promises.open(tmp, "w");
        try {
          for (let done = 0; done < bytes; ) {
            const want = Math.min(PIECE, bytes - done);
            const { bytesRead } = await fd.read(buf, 0, want, at + done);
            if (!bytesRead) throw new Error("The file is not a whole copy for sharing");
            await out.write(buf, 0, bytesRead);
            done += bytesRead;
          }
        } finally {
          await out.close();
        }
        await fs.promises.rename(tmp, target);
      }
      at += bytes;
    }
    return body.toString("utf8");
  } finally {
    await fd.close();
  }
}

module.exports = { isShared, writeShared, readShared };
