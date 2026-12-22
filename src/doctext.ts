// The text of a part document for undo and for the check of unsaved changes, without copies of its large strings.
// An imported STEP file sits in the document as text of up to tens of megabytes; JSON.stringify copied that text into
// each undo step (up to 200) and into each check of unsaved changes. Here a string longer than BLOB_MIN is written as a
// short token, and the one copy of the string is kept in a table; parsing puts the same string back. The table lives
// only in memory: the documents kept in storage and saved to files are written by JSON.stringify as before.

/** Strings at least this long are kept once, in the table (characters). A convention of this program. */
const BLOB_MIN = 65536;
const MARK = "\u0000blob:";

const tokenOf = new Map<string, string>();
const stringOf = new Map<string, string>();
let next = 0;

function intern(s: string): string {
  let t = tokenOf.get(s);
  if (t === undefined) {
    t = MARK + next++;
    tokenOf.set(s, t);
    stringOf.set(t, s);
  }
  return t;
}

/** The document as text, with each large string as a token. Equal documents give equal text. */
export function docText(doc: unknown): string {
  return JSON.stringify(doc, (_k, v) => (typeof v === "string" && v.length >= BLOB_MIN ? intern(v) : v));
}

/** The document from docText (plain JSON parses too). */
export function docParse<T = any>(text: string): T {
  return JSON.parse(text, (_k, v) => {
    if (typeof v !== "string" || !v.startsWith(MARK)) return v;
    const s = stringOf.get(v);
    if (s === undefined) throw new Error("The undo history refers to text that is no longer kept");
    return s;
  });
}

/** Forgets the strings that none of the given texts refers to (after a tab is closed). */
export function pruneBlobs(texts: Iterable<string>): void {
  const used = new Set<string>();
  const re = /\\u0000blob:\d+/g;
  for (const t of texts) for (const m of t.matchAll(re)) used.add(JSON.parse(`"${m[0]}"`));
  for (const [token, s] of stringOf) {
    if (used.has(token)) continue;
    stringOf.delete(token);
    tokenOf.delete(s);
  }
}

/** The number of strings kept, for tests. */
export const blobCount = (): number => stringOf.size;
