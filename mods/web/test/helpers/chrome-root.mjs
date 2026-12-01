import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const FIXTURE = new URL("../fixtures/local-state.json", import.meta.url);

// The Cookies schema Chrome writes (version 24, read from a temp-profile Chrome). A file without
// it is emptied by Chrome when it loads the cookie store, so a restart on the same copy would fail.
const COOKIES_SCHEMA = `
  CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);
  INSERT INTO meta VALUES ('version', '24'), ('last_compatible_version', '24');
  CREATE TABLE cookies(creation_utc INTEGER NOT NULL,host_key TEXT NOT NULL,top_frame_site_key TEXT NOT NULL,
    name TEXT NOT NULL,value TEXT NOT NULL,encrypted_value BLOB NOT NULL,path TEXT NOT NULL,expires_utc INTEGER NOT NULL,
    is_secure INTEGER NOT NULL,is_httponly INTEGER NOT NULL,last_access_utc INTEGER NOT NULL,has_expires INTEGER NOT NULL,
    is_persistent INTEGER NOT NULL,priority INTEGER NOT NULL,samesite INTEGER NOT NULL,source_scheme INTEGER NOT NULL,
    source_port INTEGER NOT NULL,last_update_utc INTEGER NOT NULL,source_type INTEGER NOT NULL,
    has_cross_site_ancestor INTEGER NOT NULL);
  CREATE UNIQUE INDEX cookies_unique_index ON cookies(host_key, top_frame_site_key, has_cross_site_ancestor, name, path, source_scheme, source_port);
`;

/** Adds one cookie row (an undecryptable value, like a copy from another machine's Chrome). */
export function insertCookie(file, { host = "example.com", name = "a" } = {}) {
  const db = new DatabaseSync(file);
  try {
    db.prepare(`INSERT INTO cookies VALUES (0, ?, '', ?, '', x'00', '/', 0, 0, 0, 0, 0, 0, 1, 0, 2, 443, 0, 0, 0)`).run(host, name);
  } finally {
    db.close();
  }
}

/**
 * A fake Chrome root in a temp dir: `Local State` from the fixture (lastUsed forced to
 * `Profile 1`), and an empty `Cookies` SQLite file in Chrome's schema for `Default` and `Profile 1`.
 * Returns {root, chromeRoot, stateDir, cacheDir, cookies(dir)}; all gone in t.after (unless `cleanup: false`: then the caller removes `root`,
 * e.g. after stopping a real Chrome that still writes into it).
 */
export async function fakeChromeRoot(t, { cleanup = true } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-browser-"));
  if (cleanup) t.after(() => fs.rm(root, { recursive: true, force: true }));
  const chromeRoot = path.join(root, "chrome");
  const state = JSON.parse(await fs.readFile(FIXTURE, "utf8"));
  state.profile.last_used = "Profile 1";
  await fs.mkdir(chromeRoot, { recursive: true });
  await fs.writeFile(path.join(chromeRoot, "Local State"), JSON.stringify(state));
  for (const dir of ["Default", "Profile 1"]) {
    await fs.mkdir(path.join(chromeRoot, dir), { recursive: true });
    const db = new DatabaseSync(path.join(chromeRoot, dir, "Cookies"));
    db.exec(COOKIES_SCHEMA);
    db.close();
  }
  return {
    root,
    chromeRoot,
    stateDir: path.join(root, "state"),
    cacheDir: path.join(root, "cache"),
    cookies: (dir) => path.join(chromeRoot, dir, "Cookies"),
  };
}
