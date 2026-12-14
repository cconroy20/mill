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

/** The file of a solid in the cache, from its name "<file>/<n>", <file> perhaps with "-2" at the end (see src/geomcache.ts). */
function refFile(cache, ref) {
  const m = /^([0-9a-f]{8,64}(?:-\d+)?)\/(\d+)$/.exec(ref);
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

const NOT_WHOLE = "The file is not a whole copy for sharing";

/** Reads a line of digits at `at`: the number, and where the next line starts. */
async function readNumberLine(fd, at) {
  const buf = Buffer.alloc(24);
  const { bytesRead } = await fd.read(buf, 0, buf.length, at);
  const end = buf.subarray(0, bytesRead).indexOf(10);
  const digits = end < 1 ? "" : buf.toString("latin1", 0, end);
  if (!/^\d{1,15}$/.test(digits)) throw new Error(NOT_WHOLE);
  return { n: Number(digits), next: at + end + 1 };
}

/** Reads exactly `n` bytes at `at`, which the caller has checked lie inside the file. */
async function readExactly(fd, n, at) {
  const buf = Buffer.alloc(n);
  for (let done = 0; done < n; ) {
    const { bytesRead } = await fd.read(buf, done, n - done, at + done);
    if (!bytesRead) throw new Error(NOT_WHOLE);
    done += bytesRead;
  }
  return buf;
}

/**
 * Reads a copy for sharing: the solids go to the cache of this computer (a solid already there is kept), and the
 * text of the assembly is returned. Each length in the file is checked against the size of the file before anything
 * is read or written, so a damaged or made-up file cannot ask for more memory or disk than the file itself holds.
 */
async function readShared(file, cache) {
  const fd = await fs.promises.open(file, "r");
  try {
    const size = (await fd.stat()).size;
    const head = await readNumberLine(fd, MAGIC.length);
    if (head.next + head.n + 1 > size) throw new Error(NOT_WHOLE);
    const body = await readExactly(fd, head.n, head.next);
    const listHead = await readNumberLine(fd, head.next + head.n + 1);
    if (listHead.next + listHead.n > size) throw new Error(NOT_WHOLE);
    let list;
    try {
      list = JSON.parse((await readExactly(fd, listHead.n, listHead.next)).toString("utf8"));
    } catch {
      throw new Error(NOT_WHOLE);
    }
    let at = listHead.next + listHead.n;
    if (!Array.isArray(list) || !list.every((e) => Array.isArray(e) && typeof e[0] === "string" && Number.isSafeInteger(e[1]) && e[1] >= 0)) throw new Error(NOT_WHOLE);
    if (at + list.reduce((t, e) => t + e[1], 0) > size) throw new Error(NOT_WHOLE);
    const targets = list.map(([ref]) => refFile(cache, ref));
    const buf = Buffer.allocUnsafe(PIECE);
    for (const [k, [, bytes]] of list.entries()) {
      const target = targets[k];
      if (!fs.existsSync(target)) {
        await fs.promises.mkdir(path.dirname(target), { recursive: true });
        const tmp = `${target}.${process.pid}.tmp`;
        const out = await fs.promises.open(tmp, "w");
        try {
          for (let done = 0; done < bytes; ) {
            const want = Math.min(PIECE, bytes - done);
            const { bytesRead } = await fd.read(buf, 0, want, at + done);
            if (!bytesRead) throw new Error(NOT_WHOLE);
            await out.write(buf, 0, bytesRead);
            done += bytesRead;
          }
        } catch (err) {
          await out.close();
          await fs.promises.rm(tmp, { force: true });
          throw err;
        }
        await out.close();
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
