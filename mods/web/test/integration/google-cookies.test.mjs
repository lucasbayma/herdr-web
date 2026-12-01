import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { launchChrome } from "../../daemon/chrome.mjs";
import { syncCookies } from "../../daemon/profiles.mjs";

// Real Chrome writes both Cookies DBs (its own schema, its own 1601-epoch times above 2^53),
// then syncCookies must carry the Web's Google rows over a fresh copy of Chrome's.
async function chromeCookies(root, name, cookies) {
  const userDataDir = path.join(root, "herdr-web", "profiles", name);
  const cacheDir = path.join(root, `cache-${name}`);
  await fs.mkdir(userDataDir, { recursive: true });
  await fs.mkdir(cacheDir, { recursive: true });
  const browser = await launchChrome({ userDataDir, cacheDir, pidFile: path.join(root, `${name}.pid`) });
  try {
    const expires = Math.floor(Date.now() / 1000) + 86400;
    await browser.send("Storage.setCookies", { cookies: cookies.map((c) => ({ ...c, path: "/", secure: true, expires })) });
  } finally {
    await browser.close(); // flushes the cookie store
  }
  return path.join(userDataDir, "Default", "Cookies");
}

function rows(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const st = db.prepare("SELECT * FROM cookies ORDER BY host_key, name");
    st.setReadBigInts(true);
    return st.all();
  } finally {
    db.close();
  }
}

test("Google rows written by real Chrome carry over a copy, every column intact", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-gcookies-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const web = await chromeCookies(root, "web", [
    { name: "SID", value: "web-sid", domain: ".google.com" },
    { name: "old", value: "web-old", domain: "example.com" },
  ]);
  const chrome = await chromeCookies(root, "chrome", [
    { name: "SID", value: "chrome-sid", domain: ".google.com" },
    { name: "keep", value: "chrome-keep", domain: "example.org" },
  ]);
  const chromeRoot = path.join(root, "chromeRoot");
  await fs.mkdir(path.join(chromeRoot, "Profile 1"), { recursive: true });
  await fs.copyFile(chrome, path.join(chromeRoot, "Profile 1", "Cookies"));
  const userDataDir = path.join(root, "udd");
  await fs.mkdir(path.join(userDataDir, "Default"), { recursive: true });
  const dst = path.join(userDataDir, "Default", "Cookies");
  await fs.copyFile(web, dst);

  const webGoogle = rows(dst).filter((r) => r.host_key === ".google.com");
  assert.equal(webGoogle.length, 1);
  assert.ok(webGoogle[0].creation_utc > 2n ** 53n);

  const logs = [];
  await syncCookies({ chromeRoot, profileDir: "Profile 1", userDataDir, force: true, log: (m) => logs.push(m) });
  assert.deepEqual(logs, []);
  const after = rows(dst);
  assert.deepEqual(after.map((r) => `${r.host_key}/${r.name}`), [".google.com/SID", "example.org/keep"]);
  assert.deepEqual(after[0], webGoogle[0]);
});
