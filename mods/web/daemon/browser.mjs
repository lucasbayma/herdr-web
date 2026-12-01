import fs from "node:fs/promises";
import path from "node:path";
import { launchChrome } from "./chrome.mjs";
import { WebError } from "./errors.mjs";
import { checkCookiesLoaded } from "./health.mjs";
import { ensurePrivateDir } from "./paths.mjs";
import { listProfiles, markStale, syncCookies } from "./profiles.mjs";

/** A profile dir becomes a path: only a dir Chrome lists, never `.`, `..` or a path. */
function usable(profiles, dir) {
  return typeof dir === "string" && dir !== "." && dir !== ".." && path.basename(dir) === dir
    && profiles.some((p) => p.dir === dir);
}

/**
 * The one Chrome of the daemon. It owns which profile's cookies Chrome runs with, and when
 * Chrome starts, restarts (profile, refresh, scale, crash) and stops (idleMs after the last page).
 */
export function createBrowser({ chromeRoot, stateDir, cacheDir, chromeBin, log = () => {}, launch = launchChrome, idleMs = 30_000 }) {
  if (!chromeRoot || !stateDir || !cacheDir) throw new Error("chromeRoot, stateDir and cacheDir are required");
  const profilesDir = path.join(stateDir, "profiles");
  const pidFile = path.join(stateDir, "chrome.pid");

  let chrome = null; // live Browser
  let chromeProfile = null; // profile dir Chrome was started with
  let dprNow = null;
  let chosen = null;
  let starting = null;
  let restarting = null;
  let idleTimer = null;
  let pages = null; // latest pageCount(n); null until Task 7 reports one
  let afterCrash = false;
  let hooks = {};
  const expected = new WeakSet(); // exits that stop() or restart() asked for
  const listeners = new Set();

  const alive = () => chrome && !chrome.dead;

  function emit(event) {
    for (const fn of [...listeners]) {
      try { fn(event); } catch {}
    }
  }

  async function callHook(name) {
    try { await hooks[name]?.(); } catch (e) { log(`hook ${name} failed: ${e?.message ?? e}`); }
  }

  function clearIdle() {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
  }

  function armIdle() {
    clearIdle();
    if (!alive() || restarting) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      ctl.stop().catch((e) => log(`idle stop failed: ${e?.message ?? e}`));
    }, idleMs);
    idleTimer.unref?.();
  }

  function watchExit(b) {
    b.exited.then(() => {
      if (chrome !== b || expected.has(b)) return;
      chrome = null;
      afterCrash = true;
      log("Chrome exited unexpectedly");
      emit({ state: "restarting", reason: "crash" });
      callHook("crashed");
    });
  }

  async function start(dpr) {
    const { profiles, lastUsed } = await listProfiles(chromeRoot);
    const dir = chosen ?? (usable(profiles, lastUsed) ? lastUsed : profiles[0]?.dir);
    if (!usable(profiles, dir)) throw new WebError("profile", "no usable Chrome profile");
    chosen = dir;
    await ensurePrivateDir(stateDir);
    await ensurePrivateDir(profilesDir);
    const userDataDir = path.join(profilesDir, dir);
    const { rows } = await syncCookies({ chromeRoot, profileDir: dir, userDataDir, force: true, log });
    const b = await launch({ userDataDir, chromeBin, pidFile, dpr, cacheDir });
    try {
      await checkCookiesLoaded(b, rows);
    } catch (e) {
      expected.add(b);
      await b.close().catch(() => {});
      if (e?.code === "profile") await markStale(userDataDir);
      throw e;
    }
    chrome = b;
    chromeProfile = dir;
    dprNow = dpr;
    watchExit(b);
    log(`Chrome ${b.pid} up (scale ${dpr})`);
    return b;
  }

  function ensureNow(dpr) {
    if (alive()) return Promise.resolve(chrome);
    chrome = null;
    if (!starting) {
      starting = start(dpr)
        .then((b) => {
          if (afterCrash && !restarting) emit({ state: "up" }); // a restart emits its own
          if (!restarting) afterCrash = false;
          return b;
        })
        .catch((e) => {
          emit({ state: "failed", code: e?.code ?? "browser" });
          throw e;
        })
        .finally(() => { starting = null; });
    }
    return starting;
  }

  async function closeChrome() {
    const b = chrome;
    chrome = null;
    if (b) {
      expected.add(b);
      await b.close();
    }
  }

  async function settle() {
    await restarting?.catch(() => {});
    await starting?.catch(() => {});
  }

  /** Same test as syncCookies({force: true}) uses to decide whether to copy. */
  async function sourceNewer(dir, userDataDir) {
    let src;
    try {
      src = (await fs.stat(path.join(chromeRoot, dir, "Cookies"))).mtimeMs;
    } catch (e) {
      throw new WebError("profile", `no Cookies for profile "${dir}"`, { cause: e });
    }
    let at = 0;
    try { at = Number((await fs.readFile(path.join(userDataDir, ".synced-at"), "utf8")).trim()) || 0; } catch {}
    return src > at;
  }

  const ctl = {
    get profile() { return chosen; },
    get dpr() { return dprNow; },

    async profiles() {
      return listProfiles(chromeRoot);
    },

    async setProfile(dir) {
      const { profiles } = await listProfiles(chromeRoot);
      if (!usable(profiles, dir)) throw new WebError("profile", `unknown profile "${String(dir)}"`);
      chosen = dir;
      await settle();
      if (alive() && chromeProfile !== dir) {
        await ctl.restart("profile");
        return { restarted: true };
      }
      return { restarted: false };
    },

    async refresh() {
      if (!chosen) return { copied: false };
      const userDataDir = path.join(profilesDir, chosen);
      if (alive() || restarting) {
        // Never overwrite the cookie copy under a running Chrome: the restart's start copies it.
        if (!(await sourceNewer(chosen, userDataDir))) return { copied: false };
        await ctl.restart("refresh");
        return { copied: true };
      }
      const { copied } = await syncCookies({ chromeRoot, profileDir: chosen, userDataDir, force: true, log });
      return { copied };
    },

    async ensure(dpr = 1) {
      clearIdle();
      while (restarting) await restarting.catch(() => {});
      return ensureNow(dpr);
    },

    restart(reason, newDpr) {
      if (restarting) return restarting;
      clearIdle(); // a timer armed before the restart must not close the new Chrome
      restarting = (async () => {
        emit({ state: "restarting", reason });
        await callHook("beforeRestart");
        const dpr = newDpr ?? dprNow ?? 1;
        await starting?.catch(() => {}); // a start already in flight finishes first
        await closeChrome();
        afterCrash = false; // a crash before this start is already reported; the restart owns "up"
        await ensureNow(dpr);
        if (!alive()) throw new WebError("browser", "Chrome exited during restart"); // the crash event was emitted
        emit({ state: "up" });
        await callHook("afterRestart");
      })().finally(() => {
        restarting = null;
        if (pages === 0) armIdle(); // the last page may have closed mid-restart
      });
      return restarting;
    },

    setHooks(h) { hooks = h ?? {}; },

    on(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    pageCount(n) {
      pages = n;
      clearIdle();
      if (n === 0) armIdle();
    },

    async stop() {
      clearIdle();
      await settle();
      await closeChrome();
      log("Chrome stopped");
    },
  };

  return ctl;
}
