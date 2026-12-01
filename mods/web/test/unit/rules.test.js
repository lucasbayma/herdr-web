import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_EXCLUDE, LOCAL_HOSTS, isExcluded, isLocal } from "../../lib/rules.js";
test("defaults", () => {
  assert.deepEqual(DEFAULT_EXCLUDE, ["meet.google.com", "zoom.us", "teams.microsoft.com"]);
  assert.equal(LOCAL_HOSTS.length, 4);
});
test("isExcluded", () => {
  assert.equal(isExcluded("https://meet.google.com/a", DEFAULT_EXCLUDE), true);
  assert.equal(isExcluded("https://a.zoom.us/j", DEFAULT_EXCLUDE), true);
  assert.equal(isExcluded("https://x.com", DEFAULT_EXCLUDE), false);
  assert.equal(isExcluded("http://localhost:3000", DEFAULT_EXCLUDE), false);
  assert.equal(isExcluded("mailto:a@b.c", []), true);
  assert.equal(isExcluded("nope", []), true);
  assert.equal(isExcluded("https://a.x.com", ["*.x.com"]), true);
  assert.equal(isExcluded("https://x.com", ["*.x.com"]), false);
});
test("isLocal", () => {
  for (const u of ["http://localhost:3000", "http://127.0.0.1/", "http://0.0.0.0:80", "http://mac.local/x"]) assert.equal(isLocal(u), true, u);
  for (const u of ["https://x.com", "nope", "mailto:a@b.c", "https://notlocalhost.com"]) assert.equal(isLocal(u), false, u);
});
