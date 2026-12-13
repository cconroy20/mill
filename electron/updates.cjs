// Check for Updates: the newest release on GitHub against the version of this copy. Mill asks GitHub only when the
// user chooses the menu item; the answer is the tag and the date of the latest release. Nothing is downloaded or
// installed here: a newer version opens the release page in the browser.
const RELEASES = "https://github.com/cconroy20/mill/releases";
const LATEST = "https://api.github.com/repos/cconroy20/mill/releases/latest";
const TIMEOUT_MS = 15000;

/** The numbers of a version ("v0.33", "0.33.0", "1.2.3-beta"), or null. */
function versionParts(v) {
  const m = /^v?(\d+(?:\.\d+)*)(?:-.*)?$/.exec(String(v ?? "").trim());
  return m ? m[1].split(".").map(Number) : null;
}

/** -1, 0 or 1 as version a is older than, equal to or newer than version b. A missing number counts as 0. */
function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  if (!pa || !pb) throw new Error(`not a version: ${!pa ? a : b}`);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/** A version as people write it: the tag without the v, and 0.33.0 as 0.33. */
function shortVersion(v) {
  const p = versionParts(v);
  if (!p) return String(v);
  while (p.length > 2 && p.at(-1) === 0) p.pop();
  return p.join(".");
}

/**
 * The newest release against `current`, as { state, current, latest, date, page }. The state is "newer" (a newer
 * release exists), "current" (this copy is the newest release or later) or "error" (with `reason`). `fetchFn` is
 * the fetch of the caller (Electron's net.fetch in the app); MILL_UPDATE_URL (tests) asks a local server instead.
 */
async function checkForUpdates(current, fetchFn, url = process.env.MILL_UPDATE_URL || LATEST) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
  try {
    let res;
    try {
      res = await fetchFn(url, { headers: { Accept: "application/vnd.github+json", "User-Agent": `Mill/${current}` }, signal: stop.signal });
    } catch (err) {
      const reason = stop.signal.aborted ? `GitHub did not answer within ${TIMEOUT_MS / 1000} seconds` : `GitHub could not be reached (${err.message})`;
      return { state: "error", current, reason };
    }
    if (!res.ok) return { state: "error", current, reason: `GitHub answered with HTTP ${res.status}` };
    const rel = await res.json().catch(() => null);
    const tag = rel?.tag_name;
    if (!versionParts(tag)) return { state: "error", current, reason: "The answer from GitHub names no version" };
    const latest = shortVersion(tag);
    const when = rel.published_at ? new Date(rel.published_at) : null;
    const date = when && !isNaN(when) ? when.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) : null;
    // The page is built here from the tag, never taken from the answer, so the browser opens only Mill's releases.
    const page = `${RELEASES}/tag/${encodeURIComponent(String(tag).trim())}`;
    return { state: compareVersions(tag, current) > 0 ? "newer" : "current", current, latest, date, page };
  } finally {
    clearTimeout(timer);
  }
}

/** The message box for a result: { message, detail, buttons, open } where `open` is the page of the first button. */
function updateMessage(r) {
  const mine = shortVersion(r.current);
  if (r.state === "newer")
    return {
      message: `Mill ${r.latest} is available`,
      detail: `This copy is version ${mine}. Version ${r.latest} was released${r.date ? ` on ${r.date}` : ""}. Download opens the release page in the browser.`,
      buttons: ["Download", "Later"],
      open: r.page,
    };
  if (r.state === "current")
    return {
      message: "Mill is up to date",
      detail: compareVersions(r.current, r.latest) > 0 ? `This copy, version ${mine}, is newer than the latest release (${r.latest}).` : `Version ${mine} is the newest release.`,
      buttons: ["OK"],
    };
  return {
    message: "Mill could not check for updates",
    detail: `${r.reason}. The releases are listed at ${RELEASES.replace(/^https:\/\//, "")}.`,
    buttons: ["Open Releases Page", "Close"],
    open: RELEASES,
  };
}

module.exports = { RELEASES, checkForUpdates, compareVersions, shortVersion, updateMessage };
