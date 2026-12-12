// Storage for the autosave and the last session. Small documents go to localStorage, which is read at once on
// start. A document too large for localStorage (a part or an assembly that holds a big STEP file) goes to
// IndexedDB, which has no such limit, and localStorage keeps only a marker that says so.

const MARK = "@indexeddb";
const DB = "mill";
const STORE = "docs";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? req.error);
    });
  } finally {
    db.close();
  }
}

// Writes of large documents are spaced out: only the newest text for a key is written once the last write is done.
const waiting = new Map<string, string>();
const busy = new Set<string>();

async function flush(key: string): Promise<void> {
  if (busy.has(key)) return;
  busy.add(key);
  try {
    while (waiting.has(key)) {
      const text = waiting.get(key)!;
      waiting.delete(key);
      await idb("readwrite", (s) => s.put(text, key));
    }
  } catch {
    /* storage is unavailable: the document is simply not autosaved */
  } finally {
    busy.delete(key);
  }
}

/** Keep a document under a key. Never throws; a failed save only means there is no autosave. */
export function keep(key: string, text: string): void {
  try {
    localStorage.setItem(key, text);
    return;
  } catch {
    /* too large for localStorage, or localStorage is unavailable */
  }
  try {
    localStorage.setItem(key, MARK);
  } catch {
    return;
  }
  waiting.set(key, text);
  void flush(key);
}

/** The document kept under a key, or null. */
export async function recall(key: string): Promise<string | null> {
  let small: string | null = null;
  try {
    small = localStorage.getItem(key);
  } catch {
    return null;
  }
  if (small !== MARK) return small;
  if (waiting.has(key)) return waiting.get(key)!;
  try {
    return (await idb<string | undefined>("readonly", (s) => s.get(key))) ?? null;
  } catch {
    return null;
  }
}

/** Drop the document kept under a key. */
export function forget(key: string): void {
  waiting.delete(key);
  try {
    if (localStorage.getItem(key) === MARK) void idb("readwrite", (s) => s.delete(key)).catch(() => {});
    localStorage.removeItem(key);
  } catch {
    /* storage is unavailable */
  }
}

/** The keys that start with a prefix. */
export function keysWith(prefix: string): string[] {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(prefix));
  } catch {
    return [];
  }
}

/** Resolves when every large document handed to keep() has been written (used before a reload in tests). */
export async function settled(): Promise<void> {
  while (waiting.size || busy.size) await new Promise((r) => setTimeout(r, 20));
}
