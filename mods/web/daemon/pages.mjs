import { createDownloads } from "./downloads.mjs";
import { WebError } from "./errors.mjs";
import { imageDims } from "./frames.mjs";
import { READ_MS, clampViewport, openPage, within } from "./page.mjs";

const AUDIBLE = `[...document.querySelectorAll("audio,video")].some(m => !m.paused && !m.muted && m.volume > 0)`;
const TRIES = 3; // opening a page again after Chrome went away under it
const MAX_WRITTEN = 32;

const isHttp = (url) => typeof url === "string" && /^https?:\/\//i.test(url);
const sameVp = (a, b) => !!a && !!b && a.width === b.width && a.height === b.height && a.dpr === b.dpr;

const asWebError = (e) => (e instanceof WebError ? e : new WebError("browser", e?.message ?? String(e), { cause: e }));

function checkTab(tab) {
  if (typeof tab !== "string" || !tab || tab.length > 256) throw new WebError("bad_request", "bad tab");
}

function checkUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new WebError("bad_request", "invalid url"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new WebError("bad_request", "only http and https urls");
}

/**
 * The tabs to close: every page unseen for `idleMs` or more (oldest first), then the least
 * recently seen until at most `max` remain. Shown and audible pages are never picked.
 */
export function pickEvictions(pages, { now, max = 6, idleMs = 1_800_000 }) {
  const byAge = pages.filter((p) => !p.shown && !p.audible).sort((a, b) => a.lastSeen - b.lastSeen);
  const out = byAge.filter((p) => now - p.lastSeen >= idleMs).map((p) => p.tab);
  let left = pages.length - out.length;
  for (const p of byAge) {
    if (left <= max) break;
    if (out.includes(p.tab)) continue;
    out.push(p.tab);
    left--;
  }
  return out;
}

/**
 * One page per Herdr tab on the daemon's one Chrome. Each method is one contract op. It keeps at
 * most `max` pages live and closes pages unseen for `idleMs`; a closed page's address and scroll
 * are kept, and it reopens there when its tab is shown again. Chrome restarts close and reopen
 * every page; a crash turns every page into saved state.
 */
export function createPages({
  browserCtl, frames, downloadsDir, tmpDir, log = () => {},
  now = Date.now, max = 6, idleMs = 1_800_000, sweepMs = 60_000,
}) {
  const live = new Map(); // tab -> entry (an open Page on the current Chrome)
  const opening = new Map(); // tab -> Promise<entry>: one open in flight per tab
  const saved = new Map(); // tab -> {url, scrollY}
  const conns = new Map(); // conn -> {tab, vp, focused}: what each connection shows
  const listeners = new Set();
  let reopen = new Set(); // tabs a restart closed, opened again once Chrome is up
  let dl = null; // {browser, downloads, failed}: the downloads of the running Chrome
  let gen = 0; // bumped when Chrome goes away (restart or crash): an open across it starts over
  let lastDpr = 1;
  let enforcing = Promise.resolve();
  let closed = false;

  function fanout(ev) {
    for (const fn of [...listeners]) {
      try { fn(ev); } catch (e) { log(`listener: ${e?.message ?? e}`); }
    }
  }

  const offChrome = browserCtl.on((e) => fanout({ ev: "chrome", ...e }));
  browserCtl.setHooks({ beforeRestart, afterRestart, crashed });
  const sweep = setInterval(() => enforce().catch((e) => log(`sweep: ${e.message}`)), sweepMs);
  sweep.unref?.();

  const count = () => browserCtl.pageCount(live.size + opening.size);
  const isShown = (tab) => [...conns.values()].some((c) => c.tab === tab);
  const dprNow = () => browserCtl.dpr ?? lastDpr;

  function connState(conn) {
    let c = conns.get(conn);
    if (!c) conns.set(conn, (c = { tab: null, vp: null, focused: false }));
    return c;
  }

  function dropDownloads() {
    dl?.downloads.close();
    dl = null;
  }

  // Chrome at `dpr` (a running Chrome is kept), with its downloads set up first (R2).
  async function chrome(dpr) {
    const b = await browserCtl.ensure(dpr);
    if (dl?.browser !== b) {
      dropDownloads();
      dl = { browser: b, downloads: createDownloads({ browser: b, tmpDir, destDir: downloadsDir, emit: fanout, log }), failed: false };
    }
    const mine = dl;
    try {
      await mine.downloads.ready;
    } catch (e) {
      if (!mine.failed) {
        mine.failed = true;
        log(`Chrome not usable: downloads: ${e.message}`);
        fanout({ ev: "chrome", state: "failed", code: "browser" });
      }
      if (dl === mine) dropDownloads(); // the next op tries again
      throw new WebError("browser", "downloads could not be set up", { cause: e });
    }
    return b;
  }

  // Frame writes as the page makes them; their pixel size is kept while a scale check waits.
  function framesFor(entry) {
    return {
      async write(tag, ext, buf) {
        const p = await frames.write(tag, ext, buf);
        if (entry.scaleCheck) {
          entry.written.set(p, imageDims(buf));
          while (entry.written.size > MAX_WRITTEN) entry.written.delete(entry.written.keys().next().value);
        }
        return p;
      },
      drop: (tag) => frames.drop(tag),
    };
  }

  // Events of `entry` go to `conn` only while it shows that tab.
  function emitFor(conn, entry) {
    return (ev) => {
      if (entry.viewer !== conn || conns.get(conn)?.tab !== entry.tab) return;
      if (ev.ev === "frame" && entry.scaleCheck?.conn === conn) checkScale(entry, ev);
      try { conn.emit(ev); } catch (e) { log(`emit: ${e?.message ?? e}`); }
    };
  }

  // The first frame after an in-place scale change says whether it worked: sharp pixels and the
  // same CSS size. If not, Chrome restarts at the new scale.
  function checkScale(entry, ev) {
    const want = entry.scaleCheck;
    entry.scaleCheck = null;
    const d = entry.written.get(ev.path);
    entry.written.clear();
    // Within 1 px: at a fractional scale Chrome says 368.333 CSS px for 368, and rounds pixels.
    const near = (a, b) => Math.abs(a - b) <= 1;
    if (d && near(d.w, want.w) && near(d.h, want.h) && near(ev.w, want.width) && near(ev.h, want.height)) {
      entry.verified = true;
      log(`scale ${want.dpr}: applied in place`);
      return;
    }
    log(`scale ${want.dpr}: not applied in place (frame ${d ? `${d.w}x${d.h}` : "unreadable"}, ${ev.w}x${ev.h} CSS); restarting Chrome`);
    browserCtl.restart("scale", want.dpr).catch((e) => log(`scale restart: ${e.message}`));
  }

  // Attach, detach and resize of one page run one at a time.
  function serial(entry, fn) {
    const run = entry.chain.then(fn);
    entry.chain = run.catch(() => {});
    return run;
  }

  // The address the page was opened for and the scroll to restore at its first load end; kept as
  // the page's saved state until then. A load that stops before any document commits (a download)
  // ends it too.
  function startLoad(entry, url, scrollY) {
    const b = entry.browser;
    const sid = entry.page.sessionId;
    let started = false;
    let committed = false;
    let done = false;
    entry.restore = { url, scrollY };
    const finish = async (loaded) => {
      if (done) return;
      done = true;
      for (const off of offs) off();
      if (loaded && scrollY > 0 && !entry.page.closed) await entry.page.scrollTo(scrollY).catch((e) => log(`scroll restore: ${e.message}`));
      if (entry.endLoad === cancel) {
        entry.restore = null;
        entry.endLoad = null;
      }
    };
    const offs = [
      b.on("Page.frameStartedLoading", (_p, s) => { if (s === sid) started = true; }),
      b.on("Page.frameNavigated", ({ frame }, s) => {
        if (s === sid && frame && !frame.parentId && frame.url !== "about:blank") committed = true;
      }),
      b.on("Page.loadEventFired", (_p, s) => {
        if (s === sid && committed) finish(true).catch((e) => log(`load: ${e.message}`));
      }),
      b.on("Page.frameStoppedLoading", (_p, s) => {
        if (s === sid && started && !committed) finish(false).catch(() => {});
      }),
    ];
    const cancel = () => { finish(false).catch(() => {}); };
    entry.endLoad = cancel;
  }

  // The user navigates: the pending restore no longer applies.
  function userNav(entry) {
    entry.endLoad?.();
    entry.restore = null;
    entry.endLoad = null;
  }

  async function closeEntry(entry) {
    entry.endLoad?.();
    entry.viewer = null;
    await entry.page.close().catch((e) => log(`page close: ${e.message}`));
  }

  async function openEntry(tab, { dpr, url, restore }) {
    for (let attempt = 1; ; attempt++) {
      const g = gen;
      const entry = {
        tab, page: null, browser: null, lastSeen: now(), viewer: null, vp: null, override: null, verified: false,
        scaleCheck: null, written: new Map(), restore: null, endLoad: null, chain: Promise.resolve(),
      };
      let b;
      try {
        b = await chrome(dpr);
        entry.page = await openPage(b, { tab, frames: framesFor(entry), log });
      } catch (e) {
        if (gen !== g && attempt < TRIES) continue; // Chrome went away under us: open on the next one
        throw e;
      }
      if (gen !== g || b.dead || closed) {
        await entry.page.close().catch(() => {});
        if (closed) throw new WebError("browser", "closed");
        if (attempt < TRIES) continue;
        throw new WebError("browser", "Chrome restarted while the page opened");
      }
      entry.browser = b;
      live.set(tab, entry);
      count();
      const st = restore ? saved.get(tab) : null;
      saved.delete(tab);
      const target = st?.url ?? url;
      if (target) {
        startLoad(entry, target, st?.scrollY ?? 0);
        await entry.page.navigate(target);
      }
      await enforce(tab).catch((e) => log(`page cap: ${e.message}`));
      return entry;
    }
  }

  // The tab's live page, or one opened for it (one open in flight per tab). `created`: this call
  // opened it with its own options; a call that joins another's open still does its own work.
  async function getPage(tab, { dpr = dprNow(), url = null, restore = true } = {}) {
    if (closed) throw new WebError("browser", "closed");
    const e = live.get(tab);
    if (e && !e.page.closed) return { entry: e, created: false };
    let p = opening.get(tab);
    const created = !p;
    if (!p) {
      p = openEntry(tab, { dpr, url, restore }).finally(() => {
        opening.delete(tab);
        count();
      });
      opening.set(tab, p);
      count();
    }
    return { entry: await p, created };
  }

  // Runs `fn` on the tab's page; again on a fresh page if the page closed under it (restart, eviction).
  async function withPage(tab, opts, fn) {
    for (let i = 1; ; i++) {
      const { entry, created } = await getPage(tab, opts);
      try {
        return await fn(entry, created);
      } catch (e) {
        if (entry.page.closed && i < TRIES) continue;
        throw e;
      }
    }
  }

  function stateOf(entry) {
    const s = entry.page.state();
    // Opened but not navigated yet: the address it is loading.
    if (entry.restore && !s.url) return { ...s, url: entry.restore.url, loading: true };
    return s;
  }

  // Shows `entry` on `conn` at `vp`. A scale other than Chrome's is tried in place first. The page
  // keeps the scale for every viewport it sets (its own and a login popup's).
  function place(conn, entry, vp) {
    return serial(entry, async () => {
      const page = entry.page;
      const c = conns.get(conn);
      if (page.closed || !c || c.tab !== entry.tab) return;
      const again = entry.viewer === conn;
      if (again && sameVp(entry.vp, vp)) return;
      const want = vp.dpr === browserCtl.dpr ? null : vp.dpr;
      if (want !== entry.override) entry.verified = false;
      // Until a frame has proved the override, every show checks it again: a check cut short (hide,
      // a tab switch before the first frame) must not leave an unproved scale in place.
      const check = want !== null && !entry.verified;
      if (again && check) {
        // Frames of the new scale must not mix with the old cast's.
        entry.viewer = null;
        await page.detach();
      }
      entry.vp = vp;
      if (want !== null) {
        // A page blocked on a JS dialog answers once the dialog is answered (a later op): no answer
        // within READ_MS is not a failure.
        const set = entry.browser.send("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: want, mobile: false }, page.sessionId);
        const failed = await within(set.then(() => null, (e) => e), READ_MS, null);
        if (!failed) {
          entry.override = want;
          if (check) {
            entry.written.clear();
            entry.scaleCheck = { conn, width: vp.width, height: vp.height, dpr: want, w: Math.round(vp.width * want), h: Math.round(vp.height * want) };
          }
        } else {
          if (page.closed) throw failed;
          log(`scale ${want}: override failed (${failed.message}); restarting Chrome`);
          browserCtl.restart("scale", want).catch((err) => log(`scale restart: ${err.message}`));
        }
      } else {
        entry.override = null; // the viewport override stays, at Chrome's own scale (attach, resize)
      }
      page.setScale(entry.override ?? 0);
      if (entry.viewer === conn) {
        await page.resize(vp);
      } else {
        entry.viewer = conn;
        await page.attach(emitFor(conn, entry), vp);
      }
      page.setFocus(c.focused);
    });
  }

  // `conn` stops showing `tab`: its page pauses.
  async function leave(conn, tab) {
    const e = live.get(tab);
    if (!e) return;
    e.lastSeen = now();
    await serial(e, async () => {
      if (e.viewer !== conn || e.page.closed) return;
      e.viewer = null;
      e.vp = null;
      e.scaleCheck = null;
      await e.page.detach();
    });
    e.lastSeen = now();
  }

  // What to keep of a page that closes: its address and scroll (the page's own, not a login popup's).
  async function snapshot(e) {
    if (e.restore) return { ...e.restore };
    const s = e.page.state();
    const url = s.popup
      ? (await within(e.browser.send("Target.getTargetInfo", { targetId: e.page.targetId }), READ_MS, null))?.targetInfo?.url
      : s.url;
    if (!isHttp(url)) return null;
    const read = s.popup
      ? e.browser.send("Runtime.evaluate", { expression: "scrollY", returnByValue: true }, e.page.sessionId).then((r) => r.result?.value)
      : e.page.scrollY();
    return { url, scrollY: Number(await within(read, READ_MS, 0)) || 0 };
  }

  async function audible(e) {
    if (!e || e.page.closed) return false;
    const r = await within(e.browser.send("Runtime.evaluate", { expression: AUDIBLE, returnByValue: true }, e.page.sessionId), READ_MS, null);
    return r?.result?.value === true;
  }

  async function evict(tab) {
    const e = live.get(tab);
    if (!e || isShown(tab)) return;
    const st = await snapshot(e);
    if (live.get(tab) !== e || isShown(tab)) return; // shown or closed meanwhile
    live.delete(tab);
    if (st) saved.set(tab, st);
    await closeEntry(e);
    count();
  }

  // The cap and the idle rule. `keep` is a page just opened for an op: it stays.
  function enforce(keep) {
    const run = enforcing.then(async () => {
      if (closed) return;
      const list = [...live.values()].map((e) => ({ tab: e.tab, lastSeen: e.lastSeen, shown: e.tab === keep || isShown(e.tab), audible: false }));
      const checked = new Set();
      for (;;) {
        const picks = pickEvictions(list, { now: now(), max, idleMs });
        const fresh = picks.filter((t) => !checked.has(t));
        if (!fresh.length) {
          for (const t of picks) await evict(t);
          return;
        }
        for (const t of fresh) {
          checked.add(t);
          list.find((p) => p.tab === t).audible = await audible(live.get(t));
        }
      }
    });
    enforcing = run.catch(() => {});
    return run;
  }

  async function beforeRestart() {
    gen++;
    dropDownloads();
    const entries = [...live.values()];
    live.clear();
    for (const e of entries) reopen.add(e.tab);
    await Promise.all(entries.map(async (e) => {
      const st = await snapshot(e);
      if (st) saved.set(e.tab, st);
      await closeEntry(e);
    }));
    count();
  }

  // Not awaited: ensure() waits for the restart, and the restart waits for this hook.
  function afterRestart() {
    const tabs = [...reopen];
    reopen = new Set();
    for (const tab of tabs) {
      (async () => {
        const { entry } = await getPage(tab);
        for (const [conn, c] of conns) if (c.tab === tab && c.vp) await place(conn, entry, c.vp);
      })().catch((e) => log(`reopen after restart: ${e.message}`));
    }
  }

  function crashed() {
    gen++;
    dropDownloads();
    reopen = new Set(); // pages come back when shown or navigated
    const entries = [...live.values()];
    live.clear();
    for (const e of entries) {
      const url = e.restore?.url ?? e.page.state().url;
      if (isHttp(url)) saved.set(e.tab, { url, scrollY: 0 });
      closeEntry(e);
    }
    count();
  }

  const op = (fn) => async (...args) => {
    try { return await fn(...args); } catch (e) { throw asWebError(e); }
  };
  const livePage = (tab) => {
    const e = live.get(tab);
    return e && !e.page.closed ? e.page : null;
  };

  return {
    // With `nav`, `url` is a link to open now: a live page goes there, and a page opened for it
    // loads it, its saved state (address, scroll) dropped. Without, `url` only seeds a new page.
    show: op(async (conn, { tab, width, height, dpr, url, nav = false } = {}) => {
      checkTab(tab);
      if (url) checkUrl(url);
      if (nav && !url) throw new WebError("bad_request", "nav needs a url");
      const vp = clampViewport({ width, height, dpr });
      lastDpr = vp.dpr;
      const c = connState(conn);
      const prev = c.tab;
      c.tab = tab;
      c.vp = vp;
      if (prev && prev !== tab) await leave(conn, prev);
      return withPage(tab, { dpr: vp.dpr, url, restore: !nav }, async (entry, created) => {
        if (nav && !created) {
          userNav(entry);
          await entry.page.navigate(url);
        }
        if (c.tab === tab && conns.get(conn) === c) {
          entry.lastSeen = now();
          await place(conn, entry, vp);
          if (entry.page.closed) throw new WebError("browser", "the page closed");
          entry.lastSeen = now();
        }
        return stateOf(entry);
      });
    }),

    hide: op(async (conn) => {
      const c = conns.get(conn);
      if (c?.tab) {
        const tab = c.tab;
        c.tab = null;
        await leave(conn, tab);
      }
      return {};
    }),

    focus: op(async (conn, on) => {
      const c = connState(conn);
      c.focused = !!(on && typeof on === "object" ? on.on : on);
      const e = c.tab ? live.get(c.tab) : null;
      if (e?.viewer === conn) e.page.setFocus(c.focused);
      return {};
    }),

    nav: op(async ({ tab, url } = {}) => {
      checkTab(tab);
      checkUrl(url);
      await withPage(tab, { url, restore: false }, async (e, created) => {
        if (created) return;
        userNav(e);
        await e.page.navigate(url);
      });
      return {};
    }),

    back: op(async ({ tab } = {}) => {
      checkTab(tab);
      await withPage(tab, {}, async (e, created) => { if (!created) { userNav(e); await e.page.back(); } });
      return {};
    }),

    forward: op(async ({ tab } = {}) => {
      checkTab(tab);
      await withPage(tab, {}, async (e, created) => { if (!created) { userNav(e); await e.page.forward(); } });
      return {};
    }),

    reload: op(async ({ tab } = {}) => {
      checkTab(tab);
      await withPage(tab, {}, async (e, created) => { if (!created) { userNav(e); await e.page.reload(); } });
      return {};
    }),

    forget: op(async ({ tab } = {}) => {
      checkTab(tab);
      saved.delete(tab);
      reopen.delete(tab);
      await opening.get(tab)?.catch(() => {});
      const e = live.get(tab);
      if (e) {
        live.delete(tab);
        await closeEntry(e);
      }
      saved.delete(tab);
      for (const c of conns.values()) if (c.tab === tab) c.tab = null;
      count();
      return {};
    }),

    input: op(async (_conn, req) => {
      const page = livePage(req?.tab);
      if (page) await page.input(req);
      return {};
    }),

    copy: op(async ({ tab } = {}) => {
      const page = livePage(tab);
      return { text: page ? await page.copy() : "" };
    }),

    dialog: op(async ({ tab, accept, text } = {}) => {
      await livePage(tab)?.answerDialog({ accept, text });
      return {};
    }),

    select: op(async ({ tab, token, index } = {}) => {
      await livePage(tab)?.chooseOption({ token, index });
      return {};
    }),

    files: op(async ({ tab, token, paths } = {}) => {
      await livePage(tab)?.setFiles({ token, paths });
      return {};
    }),

    closePopup: op(async ({ tab } = {}) => {
      await livePage(tab)?.closePopup();
      return {};
    }),

    async release(conn) {
      const c = conns.get(conn);
      conns.delete(conn);
      if (c?.tab) await leave(conn, c.tab).catch((e) => log(`release: ${e.message}`));
    },

    addListener(emit) { listeners.add(emit); },
    removeListener(emit) { listeners.delete(emit); },

    async close() {
      if (closed) return;
      closed = true;
      clearInterval(sweep);
      offChrome();
      browserCtl.setHooks({});
      await Promise.allSettled([...opening.values()]);
      const entries = [...live.values()];
      live.clear();
      await Promise.all(entries.map(closeEntry));
      dropDownloads();
      conns.clear();
      listeners.clear();
      count();
    },
  };
}
