// Check for Updates (electron/updates.cjs): versions compared, the answer of GitHub read, and the message for each
// outcome. The fetch is a stand-in, so no test asks GitHub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { RELEASES, checkForUpdates, compareVersions, shortVersion, updateMessage } = require("../electron/updates.cjs");

/** A fetch that answers with `body` and HTTP `status`, and keeps the request. */
function answer(body: unknown, status = 200) {
  const asked: { url: string; opts: any }[] = [];
  const fn = async (url: string, opts: any) => {
    asked.push({ url, opts });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return Object.assign(fn, { asked });
}

test("versions compare by their numbers", () => {
  assert.equal(compareVersions("v0.33", "0.33.0"), 0);
  assert.equal(compareVersions("v0.34", "0.33.0"), 1);
  assert.equal(compareVersions("0.33.0", "v0.34"), -1);
  assert.equal(compareVersions("v0.100", "0.99.0"), 1, "numbers, not text");
  assert.equal(compareVersions("v1.0", "0.99.9"), 1);
  assert.equal(compareVersions("0.33.1", "v0.33"), 1);
  assert.equal(compareVersions("0.34.0-beta", "v0.34"), 0, "a suffix is left out");
  assert.throws(() => compareVersions("latest", "0.33.0"));
  assert.equal(shortVersion("0.33.0"), "0.33");
  assert.equal(shortVersion("v1.0.0"), "1.0");
  assert.equal(shortVersion("0.33.2"), "0.33.2");
});

test("a newer release on GitHub", async () => {
  const fetch = answer({ tag_name: "v0.34", published_at: "2026-12-14T18:00:00Z", html_url: "https://example.com/elsewhere" });
  const r = await checkForUpdates("0.33.0", fetch, "https://api.example/latest");
  assert.equal(r.state, "newer");
  assert.equal(r.latest, "0.34");
  assert.equal(r.date, "December 14, 2026");
  assert.equal(r.page, `${RELEASES}/tag/v0.34`, "the page is Mill's own, never the address in the answer");
  assert.equal(fetch.asked[0].url, "https://api.example/latest");
  assert.equal(fetch.asked[0].opts.headers["User-Agent"], "Mill/0.33.0");
  const m = updateMessage(r);
  assert.equal(m.message, "Mill 0.34 is available");
  assert.match(m.detail, /This copy is version 0\.33\. Version 0\.34 was released on December 14, 2026\./);
  assert.deepEqual(m.buttons, ["Download", "Later"]);
  assert.equal(m.open, r.page);
});

test("this copy is the newest release, or newer", async () => {
  let r = await checkForUpdates("0.33.0", answer({ tag_name: "v0.33", published_at: "2026-12-13T00:24:33Z" }), "x");
  assert.equal(r.state, "current");
  let m = updateMessage(r);
  assert.equal(m.message, "Mill is up to date");
  assert.equal(m.detail, "Version 0.33 is the newest release.");
  assert.equal(m.open, undefined);
  r = await checkForUpdates("0.34.0", answer({ tag_name: "v0.33" }), "x");
  assert.equal(r.state, "current");
  assert.equal(r.date, null);
  m = updateMessage(r);
  assert.equal(m.detail, "This copy, version 0.34, is newer than the latest release (0.33).");
});

test("no answer, a refusal and an answer with no version", async () => {
  const down = async () => {
    throw new Error("net::ERR_INTERNET_DISCONNECTED");
  };
  let r = await checkForUpdates("0.33.0", down, "x");
  assert.equal(r.state, "error");
  assert.equal(r.reason, "GitHub could not be reached (net::ERR_INTERNET_DISCONNECTED)");
  const m = updateMessage(r);
  assert.equal(m.message, "Mill could not check for updates");
  assert.equal(m.detail, "GitHub could not be reached (net::ERR_INTERNET_DISCONNECTED). The releases are listed at github.com/cconroy20/mill/releases.");
  assert.equal(m.open, RELEASES);
  r = await checkForUpdates("0.33.0", answer({ message: "API rate limit exceeded" }, 403), "x");
  assert.equal(r.reason, "GitHub answered with HTTP 403");
  r = await checkForUpdates("0.33.0", answer({ tag_name: "nightly" }), "x");
  assert.equal(r.reason, "The answer from GitHub names no version");
  r = await checkForUpdates("0.33.0", answer(null), "x");
  assert.equal(r.state, "error");
});
