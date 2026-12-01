import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { ensurePrivateDir } from "../../daemon/paths.mjs";
import { WebError } from "../../daemon/errors.mjs";
import { parseProfiles, syncCookies, markStale, isGoogleAccountHost } from "../../daemon/profiles.mjs";

const FIXTURE = new URL("../fixtures/local-state.json", import.meta.url);

async function tmp() {
  return fs.mkdtemp(path.join(os.tmpdir(), "web-test-"));
}

async function makeChrome() {
  const root = await tmp();
  const dir = path.join(root, "chrome");
  await fs.mkdir(path.join(dir, "Profile 1"), { recursive: true });
  const src = path.join(dir, "Profile 1", "Cookies");
  const db = new DatabaseSync(src);
  db.exec("CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT)");
  db.prepare("INSERT INTO cookies VALUES (?, ?, ?)").run("example.com", "a", "b");
  db.close();
  return { root, chromeRoot: dir, src, userDataDir: path.join(root, "udd") };
}

test("parseProfiles reads the fixture", async () => {
  const json = await fs.readFile(FIXTURE, "utf8");
  assert.deepEqual(parseProfiles(json), {
    profiles: [
      { dir: "Default", name: "Seu Chrome" },
      { dir: "Profile 1", name: "Work" },
    ],
    lastUsed: "Default",
  });
});

test("parseProfiles reads each profile's account email, when Chrome has one", () => {
  const json = JSON.stringify({ profile: { info_cache: {
    "Profile 3": { name: "Acme", user_name: "ana@acme.example" },
    "Profile 5": { name: "Acme", user_name: "" },
    Default: { name: "Casa", user_name: 7 },
  } } });
  assert.deepEqual(parseProfiles(json).profiles, [
    { dir: "Default", name: "Casa" },
    { dir: "Profile 3", name: "Acme", email: "ana@acme.example" },
    { dir: "Profile 5", name: "Acme" },
  ]);
});

test("parseProfiles on empty object", () => {
  assert.deepEqual(parseProfiles("{}"), { profiles: [], lastUsed: null });
});

test("syncCookies copy, stale, force", async () => {
  const c = await makeChrome();
  const args = { chromeRoot: c.chromeRoot, profileDir: "Profile 1", userDataDir: c.userDataDir };
  const dst = path.join(c.userDataDir, "Default", "Cookies");

  assert.deepEqual(await syncCookies({ ...args, force: false }), { copied: true, rows: 1 });
  assert.equal((await fs.stat(dst)).mode & 0o777, 0o600);
  assert.deepEqual(await syncCookies({ ...args, force: false }), { copied: false, rows: 1 });

  await markStale(c.userDataDir);
  assert.deepEqual(await syncCookies({ ...args, force: false }), { copied: true, rows: 1 });

  assert.deepEqual(await syncCookies({ ...args, force: true }), { copied: false, rows: 1 });

  const later = new Date(Date.now() + 60_000);
  await fs.utimes(c.src, later, later);
  assert.deepEqual(await syncCookies({ ...args, force: true }), { copied: true, rows: 1 });
});

// A writer killed mid-transaction after its changes spilled into the file: the journal stays hot,
// as after Chrome dies in the middle of a cookie commit. A read-only open cannot roll it back.
function leaveHotJournal(file) {
  const db = new DatabaseSync(file);
  const ins = db.prepare("INSERT INTO cookies VALUES (?, ?, ?)");
  for (let i = 0; i < 2000; i++) ins.run(`h${i}.test`, "n", "x".repeat(200));
  db.close();
  const r = spawnSync(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(file)});
    db.exec("PRAGMA cache_size = 1");
    db.exec("BEGIN");
    db.exec("UPDATE cookies SET value = 'y'");
    process.kill(process.pid, "SIGKILL");
  `]);
  assert.equal(r.signal, "SIGKILL");
}

for (const [name, spoil] of [
  ["garbage bytes", (dst) => fs.writeFile(dst, Buffer.alloc(4096, 0x5a))],
  ["a hot journal", async (dst) => leaveHotJournal(dst)],
]) {
  test(`syncCookies copies again over a copy it cannot read (${name})`, async () => {
    const c = await makeChrome();
    const args = { chromeRoot: c.chromeRoot, profileDir: "Profile 1", userDataDir: c.userDataDir, force: true };
    const dst = path.join(c.userDataDir, "Default", "Cookies");
    assert.deepEqual(await syncCookies(args), { copied: true, rows: 1 });
    await spoil(dst);
    assert.throws(() => new DatabaseSync(dst, { readOnly: true }).prepare("SELECT count(*) FROM cookies").get());
    assert.deepEqual(await syncCookies(args), { copied: true, rows: 1 }); // source unchanged, copy unreadable
    await assert.rejects(fs.stat(`${dst}-journal`));
    assert.deepEqual(await syncCookies(args), { copied: false, rows: 1 }); // readable again: reused
  });
}

test("syncCookies throws profile error for a missing source", async () => {
  const c = await makeChrome();
  await assert.rejects(
    syncCookies({ chromeRoot: c.chromeRoot, profileDir: "Nope", userDataDir: c.userDataDir, force: false }),
    (e) => e instanceof WebError && e.code === "profile",
  );
});

test("ensurePrivateDir leaves mode 700", async () => {
  const root = await tmp();
  const d = path.join(root, "a", "b");
  await ensurePrivateDir(d);
  assert.equal((await fs.stat(d)).mode & 0o777, 0o700);
});

test("isGoogleAccountHost", () => {
  for (const h of ["google.com", ".google.com", "accounts.google.com", ".accounts.google.com", "google.com.br", ".google.co.uk",
    "google.de", "www.google.fr", "youtube.com", ".youtube.com", "m.youtube.com"]) {
    assert.equal(isGoogleAccountHost(h), true, h);
  }
  for (const h of ["notgoogle.com", "googleusercontent.com", "google.com.evil.io", "youtube-nocookie.com", "ytimg.com",
    "gstatic.com", "example.com", "evilgoogle.com", "google.com.evil.com", ""]) {
    assert.equal(isGoogleAccountHost(h), false, h);
  }
});

// Chrome stores times as microseconds since 1601: about 1.34e16, above 2^53.
const CHROME_TIME = 13_400_000_000_123_456n;

const COOKIES_SCHEMA = `CREATE TABLE cookies (creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, top_frame_site_key TEXT NOT NULL,
  name TEXT NOT NULL, value TEXT NOT NULL, encrypted_value BLOB NOT NULL, path TEXT NOT NULL, expires_utc INTEGER NOT NULL,
  is_secure INTEGER NOT NULL, last_access_utc INTEGER NOT NULL, last_update_utc INTEGER NOT NULL,
  UNIQUE (host_key, top_frame_site_key, name, path))`;

function makeCookiesDb(file, version, rows, salt = 0n) {
  const db = new DatabaseSync(file);
  db.exec(COOKIES_SCHEMA);
  db.exec("CREATE TABLE meta (key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR)");
  db.prepare("INSERT INTO meta VALUES ('version', ?)").run(String(version));
  const ins = db.prepare("INSERT INTO cookies VALUES (?, ?, '', ?, '', ?, '/', ?, 1, ?, ?)");
  rows.forEach(([host, name, blob], i) => {
    const t = CHROME_TIME + salt + BigInt(i);
    ins.run(t, host, name, Buffer.from(blob), t + 400_000_000_000_007n, t + 11n, t + 13n);
  });
  db.close();
}

/** Every column of every row, integers as BigInt, blobs as hex. */
function readFull(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const st = db.prepare("SELECT * FROM cookies ORDER BY host_key, name");
    st.setReadBigInts(true);
    return st.all().map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) =>
      [k, v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v])));
  } finally {
    db.close();
  }
}

function readRows(file) {
  return readFull(file).map((r) => [r.host_key, r.name, Buffer.from(r.encrypted_value, "hex").toString()]);
}

async function makeGoogleChrome(version, rows) {
  const root = await tmp();
  const chromeRoot = path.join(root, "chrome");
  await fs.mkdir(path.join(chromeRoot, "Profile 1"), { recursive: true });
  const src = path.join(chromeRoot, "Profile 1", "Cookies");
  makeCookiesDb(src, version, rows, 1_000_000n);
  const userDataDir = path.join(root, "udd");
  const dst = path.join(userDataDir, "Default", "Cookies");
  return { chromeRoot, src, userDataDir, dst, args: { chromeRoot, profileDir: "Profile 1", userDataDir } };
}

const CHROME_ROWS = [
  [".google.com", "SID", "chrome-google-sid"],
  [".youtube.com", "LOGIN_INFO", "chrome-yt"],
  ["accounts.google.com.br", "X", "chrome-br"],
  ["example.com", "a", "chrome-a-new"],
  [".claude.ai", "s", "chrome-claude"],
];

test("syncCookies first copy has Chrome's non-Google rows and no Google rows", async () => {
  const c = await makeGoogleChrome(24, CHROME_ROWS);
  const logs = [];
  assert.deepEqual(await syncCookies({ ...c.args, log: (m) => logs.push(m) }), { copied: true, rows: 2 });
  assert.deepEqual(readRows(c.dst), [[".claude.ai", "s", "chrome-claude"], ["example.com", "a", "chrome-a-new"]]);
  assert.deepEqual(logs, []); // a first copy drops Google rows silently: nothing to carry
});

test("syncCookies forced copy keeps the Web's own Google rows byte for byte", async () => {
  const c = await makeGoogleChrome(24, CHROME_ROWS);
  await fs.mkdir(path.dirname(c.dst), { recursive: true });
  makeCookiesDb(c.dst, 24, [
    [".google.com", "SID", "web-google-sid"],
    [".youtube.com", "LOGIN_INFO", "web-yt"],
    ["example.com", "a", "web-a-old"],
    ["gone.test", "g", "web-gone"],
  ]);
  const logs = [];
  const prevGoogle = readFull(c.dst).filter((r) => isGoogleAccountHost(r.host_key));
  const r = await syncCookies({ ...c.args, force: true, log: (m) => logs.push(m) });
  assert.equal(r.copied, true);
  // F1: Chrome-sized integers (> 2^53) round-trip exactly, column by column, blobs byte for byte.
  assert.ok(prevGoogle.length === 2 && prevGoogle.every((x) => x.creation_utc > 2n ** 53n));
  assert.deepEqual(readFull(c.dst).filter((x) => isGoogleAccountHost(x.host_key)), prevGoogle);
  assert.equal(r.rows, 4);
  assert.equal(logs.length, 0);
  assert.deepEqual(readRows(c.dst), [
    [".claude.ai", "s", "chrome-claude"],
    [".google.com", "SID", "web-google-sid"],
    [".youtube.com", "LOGIN_INFO", "web-yt"],
    ["example.com", "a", "chrome-a-new"],
  ]);
});

test("syncCookies carries nothing and logs once when the meta version differs", async () => {
  const c = await makeGoogleChrome(25, CHROME_ROWS);
  await fs.mkdir(path.dirname(c.dst), { recursive: true });
  makeCookiesDb(c.dst, 24, [[".google.com", "SID", "web-google-sid"]]);
  const logs = [];
  const r = await syncCookies({ ...c.args, force: true, log: (m) => logs.push(m) });
  assert.deepEqual(r, { copied: true, rows: 2 });
  assert.match(logs[0], /schema changed/);
  assert.deepEqual(readRows(c.dst).map((x) => x[0]), [".claude.ai", "example.com"]);
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /web-google-sid/);
});

test("syncCookies copies with no Google rows when the previous copy is unreadable", async () => {
  const c = await makeGoogleChrome(24, CHROME_ROWS);
  await fs.mkdir(path.dirname(c.dst), { recursive: true });
  await fs.writeFile(c.dst, Buffer.alloc(4096, 0x5a));
  const logs = [];
  assert.deepEqual(await syncCookies({ ...c.args, force: true, log: (m) => logs.push(m) }), { copied: true, rows: 2 });
  assert.deepEqual(readRows(c.dst).map((x) => x[0]), [".claude.ai", "example.com"]);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /cannot be (opened|read)/);
  assert.doesNotMatch(logs[0], /schema/);
});

// The Web's Chrome killed in the middle of a cookie commit (Browser.close's grace ran out, a stale
// Chrome killed at start, a logout): the previous copy has a hot journal. No Chrome holds the copy
// while it is copied, so the carry opens it read-write, SQLite rolls the journal back, and the Web's
// own Google rows still move to the new copy.
function leaveHotCookiesJournal(file) {
  const db = new DatabaseSync(file);
  const ins = db.prepare("INSERT INTO cookies VALUES (?, 'pad.test', '', ?, '', ?, '/', 1, 1, 1, 1)");
  db.exec("BEGIN");
  for (let i = 0; i < 2000; i++) ins.run(CHROME_TIME + BigInt(i), `n${i}`, Buffer.alloc(200, 1));
  db.exec("COMMIT");
  db.close();
  const r = spawnSync(process.execPath, ["-e", `
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(${JSON.stringify(file)});
    db.exec("PRAGMA cache_size = 1");
    db.exec("BEGIN");
    db.exec("UPDATE cookies SET encrypted_value = zeroblob(300)");
    process.kill(process.pid, "SIGKILL");
  `]);
  assert.equal(r.signal, "SIGKILL");
}

test("syncCookies carries the Web's Google rows from a previous copy left with a hot journal", async () => {
  const c = await makeGoogleChrome(24, CHROME_ROWS);
  await fs.mkdir(path.dirname(c.dst), { recursive: true });
  makeCookiesDb(c.dst, 24, [[".google.com", "SID", "web-google-sid"], [".youtube.com", "LOGIN_INFO", "web-yt"]]);
  const prevGoogle = readFull(c.dst).filter((r) => isGoogleAccountHost(r.host_key));
  assert.ok(prevGoogle.length === 2 && prevGoogle.every((x) => x.creation_utc > 2n ** 53n));
  leaveHotCookiesJournal(c.dst);
  await fs.access(`${c.dst}-journal`);
  assert.throws(() => new DatabaseSync(c.dst, { readOnly: true }).prepare("SELECT count(*) FROM cookies").get(), "the journal is hot");
  const logs = [];
  const r = await syncCookies({ ...c.args, force: true, log: (m) => logs.push(m) });
  assert.deepEqual(logs, []);
  assert.deepEqual(r, { copied: true, rows: 4 });
  assert.deepEqual(readFull(c.dst).filter((x) => isGoogleAccountHost(x.host_key)), prevGoogle, "byte for byte, BigInt times");
  assert.deepEqual(readRows(c.dst), [
    [".claude.ai", "s", "chrome-claude"],
    [".google.com", "SID", "web-google-sid"],
    [".youtube.com", "LOGIN_INFO", "web-yt"],
    ["example.com", "a", "chrome-a-new"],
  ]);
  await assert.rejects(fs.stat(`${c.dst}-journal`));
});
