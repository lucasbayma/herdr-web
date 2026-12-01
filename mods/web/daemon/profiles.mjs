import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { WebError } from "./errors.mjs";
import { CHROME_ROOT, ensurePrivateDir } from "./paths.mjs";

const MAX_ATTEMPTS = 3;

export function parseProfiles(localStateJson) {
  let state;
  try {
    state = JSON.parse(localStateJson);
  } catch (e) {
    throw new WebError("profile", "Chrome Local State is not valid JSON", { cause: e });
  }
  const cache = state?.profile?.info_cache ?? {};
  const profiles = Object.entries(cache)
    .map(([dir, info]) => {
      const p = { dir, name: String(info?.name ?? dir) };
      // The account signed in to the profile: the mod's menu tells profiles of the same name apart
      // by it. The person's own data, for their own screen: never logged.
      if (typeof info?.user_name === "string" && info.user_name !== "") p.email = info.user_name;
      return p;
    })
    .sort((a, b) => {
      if (a.dir === "Default") return -1;
      if (b.dir === "Default") return 1;
      return a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0;
    });
  const last = state?.profile?.last_used;
  return { profiles, lastUsed: typeof last === "string" ? last : null };
}

export async function listProfiles(chromeRoot = CHROME_ROOT) {
  let text;
  try {
    text = await fs.readFile(path.join(chromeRoot, "Local State"), "utf8");
  } catch (e) {
    throw new WebError("profile", "cannot read Chrome Local State", { cause: e });
  }
  return parseProfiles(text);
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

function countRows(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return Number(db.prepare("SELECT count(*) AS n FROM cookies").get().n);
  } finally {
    db.close();
  }
}

/** True for cookie hosts that carry Google sign-in: google.com, Google's country domains, youtube.com. */
export function isGoogleAccountHost(hostKey) {
  const h = String(hostKey ?? "").replace(/^\./, "").toLowerCase();
  return /(^|\.)(youtube\.com|google\.(com|(com?\.)?[a-z]{2}))$/.test(h);
}

/** The meta version row, or null when there is no meta table or row. A read error throws. */
function metaVersion(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get()) return null;
  const row = db.prepare("SELECT value FROM meta WHERE key = 'version'").get();
  return row ? String(row.value) : null;
}

function columnNames(db) {
  return db.prepare("PRAGMA table_info(cookies)").all().map((c) => c.name);
}

/**
 * Google binds its session to the person's own Chrome, so a copied Google session is rejected and
 * signs the Web out. The new copy drops Chrome's Google rows and keeps the Web's own (encrypted
 * values move untouched). Every integer moves as a BigInt: Chrome's times (microseconds since 1601)
 * exceed 2^53. When the previous copy exists but its rows cannot be carried, one log line says why
 * (never a host or a value beyond "Google"). A first copy, with no previous file, logs nothing.
 */
function carryGoogleRows(prev, tmp, log, hadPrev) {
  const out = new DatabaseSync(tmp);
  try {
    const hosts = out.prepare("SELECT DISTINCT host_key FROM cookies").all().map((r) => r.host_key);
    const del = out.prepare("DELETE FROM cookies WHERE host_key = ?");
    for (const h of hosts) if (isGoogleAccountHost(h)) del.run(h);
    if (!hadPrev) return;
    // Read-write, so SQLite rolls back a hot journal (the Web's Chrome killed mid-commit), which a
    // read-only open cannot. Safe: no Chrome holds the copy while it is copied (start copies before
    // the launch, restart closes Chrome first, refresh copies only with no Chrome running, and the
    // daemon kills a stale Chrome before anything else).
    let old;
    try {
      old = new DatabaseSync(prev);
    } catch {
      log("Google cookies not carried: previous copy cannot be opened");
      return;
    }
    try {
      let rows;
      let cols;
      try {
        if (metaVersion(old) !== metaVersion(out)) {
          log("Google cookies not carried: cookie schema changed between copies");
          return;
        }
        const have = new Set(columnNames(old));
        cols = columnNames(out).filter((c) => have.has(c));
        const sel = old.prepare("SELECT * FROM cookies");
        sel.setReadBigInts(true);
        rows = sel.all().filter((r) => isGoogleAccountHost(r.host_key));
      } catch (e) {
        log(`Google cookies not carried: previous copy cannot be read (${e?.code ?? "error"})`);
        return;
      }
      if (!rows.length) return;
      const q = cols.map((c) => `"${c}"`).join(", ");
      const ins = out.prepare(`INSERT OR REPLACE INTO cookies (${q}) VALUES (${cols.map(() => "?").join(", ")})`);
      out.exec("BEGIN");
      try {
        for (const r of rows) ins.run(...cols.map((c) => r[c]));
        out.exec("COMMIT");
      } catch (e) {
        out.exec("ROLLBACK");
        log(`Google cookies not carried: insert failed (${e?.code ?? "error"})`);
      }
    } finally {
      old.close();
    }
  } finally {
    out.close();
  }
}

async function copyOnce(src, dst, log) {
  const tmp = `${dst}.tmp`;
  await fs.rm(tmp, { force: true });
  const from = new DatabaseSync(src, { readOnly: true });
  try {
    await backup(from, tmp);
  } finally {
    from.close();
  }
  carryGoogleRows(dst, tmp, log, await exists(dst));
  const check = new DatabaseSync(tmp, { readOnly: true });
  let result;
  try {
    result = check.prepare("PRAGMA quick_check").get();
  } finally {
    check.close();
  }
  if (Object.values(result)[0] !== "ok") throw new Error("quick_check failed");
  await fs.chmod(tmp, 0o600);
  await fs.rm(`${dst}-journal`, { force: true });
  await fs.rm(`${dst}-wal`, { force: true });
  await fs.rename(tmp, dst);
}

export async function syncCookies({ chromeRoot = CHROME_ROOT, profileDir, userDataDir, force = false, log = () => {} }) {
  const src = path.join(chromeRoot, profileDir, "Cookies");
  const defaultDir = path.join(userDataDir, "Default");
  const dst = path.join(defaultDir, "Cookies");
  const stamp = path.join(userDataDir, ".synced-at");
  try {
    let srcStat;
    try {
      srcStat = await fs.stat(src);
    } catch (e) {
      throw new WebError("profile", `no Cookies for profile "${profileDir}"`, { cause: e });
    }
    let need = !(await exists(dst));
    if (!need && force) {
      let syncedAt = 0;
      try {
        syncedAt = Number((await fs.readFile(stamp, "utf8")).trim()) || 0;
      } catch {}
      need = srcStat.mtimeMs > syncedAt;
    }
    if (!need) {
      try {
        return { copied: false, rows: countRows(dst) };
      } catch {
        // The copy cannot be read: a hot journal after Chrome died mid-commit (a read-only open
        // cannot roll it back), or a damaged file. Copy again; copyOnce drops the old journal.
        need = true;
      }
    }

    await ensurePrivateDir(userDataDir);
    await ensurePrivateDir(defaultDir);
    let lastErr;
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      try {
        await copyOnce(src, dst, log);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (lastErr) throw new WebError("profile", "could not copy cookies", { cause: lastErr });
    await fs.writeFile(stamp, String(Date.now()), { mode: 0o600 });
    return { copied: true, rows: countRows(dst) };
  } catch (e) {
    if (e instanceof WebError) throw e;
    throw new WebError("profile", "cookie sync failed", { cause: e });
  }
}

export async function markStale(userDataDir) {
  await fs.rm(path.join(userDataDir, ".synced-at"), { force: true });
  await fs.rm(path.join(userDataDir, "Default", "Cookies"), { force: true });
}
