// The panel's side of the daemon, apart from Herdr: what the view wants (the visible tab at its
// viewport, links, the address bar), what this connection has been sent, and what the daemon's
// events say. main.js feeds it from render, timers and clicks (want, act), hands it every client
// event (onEvent) and runs pump() in its own cx.spawn loop each time next() resolves. It imports
// nothing from herdr or gpui, so Node tests drive it with a fake client.
import { profileToPin } from "./profile.js";
import { rememberTab, pruneTabs } from "./tabs.js";
import { pushRecent } from "./address.js";
import { pushLayer, acceptFrame } from "./layers.js";
import { createOptimistic } from "./scroll.js";
import { takeReply } from "./reply.js";
import { REFRESH_NOTHING } from "../ui/copy.js";

export const NAV_MAX_AGE_MS = 60000;
export const RETRY_MS = 1000; // after a lost connection, the one reconnect waits this long
const NAV = "web.nav";
const PROFILE = "web.profile";
const REFRESH = "web.refresh";
const RESTARTS = new Set(["crash", "profile", "refresh", "scale"]);
const BLANK = { url: "", title: "", loading: false, canBack: false, canForward: false, maxY: 0, popup: false };

export const isHttp = (url) => typeof url === "string" && /^https?:\/\//i.test(url);
const isSet = (s) => typeof s === "string" && s !== "";
// What makes the person's act on the page, as Chrome's user activation counts it: a press or a key.
const activates = (op, args) => (op === "mouse" && args.type === "mousePressed") || (op === "key" && (args.type === "keyDown" || args.type === "rawKeyDown"));

// shared("web.nav") -> the link to open, or null: newer than the last one handled, and young.
export function pendingNav(nav, handledSeq, now) {
  if (!nav || typeof nav !== "object") return null;
  const { seq, tab, url } = nav;
  if (typeof seq !== "number" || !isSet(tab) || !isSet(url)) return null;
  if (seq <= (handledSeq || 0) || now - seq >= NAV_MAX_AGE_MS) return null;
  return { seq, tab, url };
}

// The page area's size (window px) -> the CSS viewport the daemon renders, or null before both
// the size and the screen's backing scale are known.
export function viewport(size, zoom, backing) {
  if (!(size?.width > 0) || !(size?.height > 0) || !(backing > 0)) return null;
  const z = zoom > 0 ? zoom : 1;
  return { width: Math.round(size.width / z), height: Math.round(size.height / z), dpr: backing * z };
}

export function sameViewport(a, b) {
  if (a === b) return true;
  return Boolean(a && b && a.width === b.width && a.height === b.height && a.dpr === b.dpr);
}

// The machine a tab id lives on: the `<machine>/` prefix of a remote id (as spaces() reports
// them, e.g. "dev-vm/tb5d…"); null for this computer's, which have none.
export function tabMachine(id) {
  const i = id.indexOf("/");
  return i < 0 ? null : id.slice(0, i);
}

// The stored tab ids pruning must keep, or null before spaces() lists anything: every live tab,
// and every stored one whose machine is not known to be ready (loading, offline, or a prefix no
// listed machine has), since its tab may still be open there. This computer counts as ready
// when machines() does not list it.
export function keptTabIds(spaces, machines, storedIds) {
  if (!Array.isArray(spaces) || spaces.length === 0) return null;
  const list = Array.isArray(machines) ? machines : [];
  const ready = new Set(list.filter((m) => m?.layout === "ready").map((m) => m.name ?? null));
  if (!list.some((m) => (m?.name ?? null) === null)) ready.add(null);
  const live = spaces.flatMap((s) => (s?.tabs ?? []).map((t) => t?.id).filter(isSet));
  return [...live, ...(storedIds ?? []).filter((id) => !ready.has(tabMachine(id)))];
}

// The address asked for ({url, from}) shows until the page has moved away from `from`.
export function settleNav(nav, page) {
  return nav && page?.url && page.url !== nav.from ? null : nav;
}

// What to send next, in order. `sent`: what this connection last showed ({tab, vp}; {tab: null}
// after hide; null when nothing yet). A link or user op for the visible tab waits for its show:
// a nav first would start Chrome at scale 1. A link for the visible tab rides on its show
// (`nav: true`): a page the daemon opens for it loads the link, never its saved address first.
// Otherwise a show's url (the remembered address) only seeds a page that has none.
export function nextOps({ wanted, sent, link = null, queue = [], remembered = null }) {
  const ops = [];
  const { tab, vp } = wanted;
  const waiting = tab && !vp ? tab : null; // the visible tab, before its size is known
  let linked = false; // the link went with the show
  if (tab && vp) {
    if (!(sent?.tab === tab && sameViewport(sent.vp, vp))) {
      linked = link?.tab === tab && isHttp(link.url);
      const url = linked ? link.url : isHttp(remembered) ? remembered : null;
      const args = { tab, width: vp.width, height: vp.height, dpr: vp.dpr, ...(url ? { url } : {}), ...(linked ? { nav: true } : {}) };
      ops.push({ kind: "show", op: "show", vp, ...(linked ? { seq: link.seq } : {}), args });
    }
  } else if (!tab && sent?.tab) {
    ops.push({ kind: "hide", op: "hide", args: {} });
  }
  if (link && !linked && link.tab !== waiting) ops.push({ kind: "link", op: "nav", seq: link.seq, args: { tab: link.tab, url: link.url } });
  for (const item of queue) if (item.args.tab !== waiting) ops.push({ kind: "queue", op: item.op, args: item.args, item });
  return ops;
}

function readPage(s) {
  return {
    url: typeof s?.url === "string" ? s.url : "",
    title: typeof s?.title === "string" ? s.title : "",
    loading: Boolean(s?.loading),
    canBack: Boolean(s?.canBack),
    canForward: Boolean(s?.canForward),
    maxY: Number(s?.maxY) || 0,
    popup: Boolean(s?.popup),
  };
}

function readJson(storage, key, ok, fallback) {
  try {
    const v = JSON.parse(storage?.getItem(key));
    return ok(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

export class Panel {
  constructor({ client, storage, shared, setShared, now = Date.now, log = () => {}, notify = () => {} }) {
    this.client = client;
    this.log = log; // (where, error): what the daemon refused that nobody shows
    this.notify = notify; // Herdr's notify()
    this.storage = storage;
    this.shared = shared;
    this.setShared = setShared;
    this.now = now;
    this.tabs = readJson(storage, "tabs", (v) => v && typeof v === "object" && !Array.isArray(v), {});
    this.recent = readJson(storage, "recent", Array.isArray, []).filter(isHttp);
    this.navSeq = Number(storage?.getItem("navSeq")) || 0;
    // Wanted, by the view.
    this.wanted = { tab: null, vp: null };
    this.opened = false; // the panel was shown at the last want()
    this.seenProfile = shared(PROFILE);
    this.refreshSeq = takeReply(shared(REFRESH), 0)?.seq ?? 0; // one from before this panel is not sent
    this.link = null; // the pending web.nav
    this.queue = []; // user ops ({op, args: {tab, url?}}), page answers and refresh, in order
    this.forgets = new Set(); // closed tabs, forgotten once connected
    this.press = null; // {tab, at, button, x, y}: the last mousePressed this panel sent (x, y: CSS px in the page)
    this.activation = null; // {tab, at}: the last press or key down this panel sent
    // This connection.
    this.conn = null; // {hello, profiled, profile} from `connected` until `disconnected`
    this.sent = null;
    this.holdUntil = 0;
    this.retried = false; // the one reconnect is spent, and no show has landed since
    this.closed = false;
    // What the page area shows: the tab whose page this is.
    this.tab = null;
    this.page = { ...BLANK };
    this.layers = [];
    this.scroll = createOptimistic();
    this.navUrl = null; // {url, from}: an address being loaded
    this.failure = null; // {code: "browser" | "profile"}
    this.restarting = null; // why Chrome restarts (crash, profile, refresh, scale): until the next frame
    this.profiles = [];
    this.focusOnShow = false;
    this.focusWanted = false;
    this.pageFocused = false; // the page area holds the keyboard (setFocus)
    this.dirty = false;
    this.waiter = null;
  }

  // The address bar's text.
  get address() {
    const link = this.link && this.link.tab === this.tab ? this.link.url : null;
    return this.navUrl?.url ?? link ?? this.page.url;
  }

  // The tab has no page to show: the address input and the recent addresses instead.
  get empty() {
    return Boolean(this.tab) && !this.address;
  }

  // The tab page input goes to, or null: the page this connection shows, with no message over it.
  get inputTab() {
    const tab = this.tab;
    if (!tab || !this.conn || this.failure || this.empty || this.sent?.tab !== tab) return null;
    return tab;
  }

  // Page input (presses, keys, text): fire and forget, and only for inputTab.
  input(op, args) {
    if (!this.client || !args?.tab || args.tab !== this.inputTab) return;
    this.client.send(op, args);
    const at = this.now();
    if (op === "mouse" && args.type === "mousePressed") this.press = { tab: args.tab, at, button: args.button, x: args.x, y: args.y };
    if (activates(op, args)) this.activation = { tab: args.tab, at };
  }

  // When this panel last sent a press to `tab` (now() ms), or null: a select list opens only right
  // after one.
  pressedAt(tab) {
    return this.press && this.press.tab === tab ? this.press.at : null;
  }

  // The last press this panel sent to `tab`: {at, button, x, y}, or null. The right-click menu
  // opens only right after a right one, at its point.
  lastPress(tab) {
    const p = this.press;
    return p && p.tab === tab ? { at: p.at, button: p.button, x: p.x, y: p.y } : null;
  }

  // When this panel last sent `tab` a press or a key down (now() ms), or null: a page's own copy
  // reaches the clipboard only right after one.
  activatedAt(tab) {
    return this.activation && this.activation.tab === tab ? this.activation.at : null;
  }

  // Page input with a reply (one move or wheel in flight, copy), only for inputTab: never the
  // thing that connects. Resolves null when dropped.
  ask(op, args) {
    if (!args?.tab || args.tab !== this.inputTab) return Promise.resolve(null);
    return this.client.request(op, args);
  }

  // From render and the window timer: whether the page area holds the keyboard. The daemon hears
  // each change (`focus`): its slow frame rate is for a page without it.
  setFocus(on) {
    const f = Boolean(on);
    if (f === this.pageFocused) return;
    this.pageFocused = f;
    this.wake();
  }

  // From render, the window timer and size changes: wakes the pump when something changed.
  want({ tab = null, vp = null, panelShown = false }) {
    let wake = false;
    if (panelShown && !this.opened) {
      this.focusOnShow = true;
      wake = this.clearFailure() || wake; // opening the panel again is a retry
    }
    this.opened = panelShown;
    if (tab !== this.wanted.tab || !sameViewport(vp, this.wanted.vp)) {
      if (!sameViewport(vp, this.wanted.vp)) this.scroll.reset(); // the frames come at another size
      this.wanted = { tab, vp };
      wake = true;
    }
    if (tab && tab !== this.tab) this.switchTo(tab);
    const nav = pendingNav(this.shared(NAV), this.navSeq, this.now());
    if (nav && nav.seq !== this.link?.seq) {
      this.link = nav;
      this.clearFailure();
      wake = true;
    }
    const profile = this.shared(PROFILE);
    if (profile !== this.seenProfile) {
      this.seenProfile = profile;
      this.clearFailure();
      wake = true;
    }
    // "Trazer logins do Chrome" (the profile menu): once per new seq, and the person acting.
    const refresh = takeReply(this.shared(REFRESH), this.refreshSeq);
    if (refresh) {
      this.refreshSeq = refresh.seq;
      this.clearFailure();
      this.queue.push({ op: "refresh", args: {} });
      wake = true;
    }
    if (wake) this.wake();
  }

  // From the window timer only (render runs on every frame): closed tabs leave the store, and are
  // forgotten in the daemon once connected.
  prune({ spaces = null, machines = null } = {}) {
    const keep = keptTabIds(spaces, machines, Object.keys(this.tabs));
    if (!keep) return;
    const { store, gone } = pruneTabs(this.tabs, keep);
    if (!gone.length) return;
    this.tabs = store;
    this.save("tabs", store);
    for (const t of gone) this.forgets.add(t);
    this.wake();
  }

  // The person asked: "nav" (url), "back", "forward", "reload" on the visible tab, or "retry".
  act(kind, url) {
    this.clearFailure();
    if (kind === "retry") this.sent = null;
    else this.scroll.reset(); // a new page, or the same one from the top
    const tab = this.wanted.tab;
    if (tab && kind === "nav" && isHttp(url)) {
      this.queue.push({ op: "nav", args: { tab, url } });
      if (tab === this.tab) this.navUrl = { url, from: this.page.url };
    } else if (tab && (kind === "back" || kind === "forward" || kind === "reload")) {
      this.queue.push({ op: kind, args: { tab } });
    }
    this.wake();
  }

  // An answer to the page (dialog, select, files) or closePopup, from the overlays and strips:
  // sent in order by the pump, after the show of the tab it names.
  post(op, args) {
    this.queue.push({ op, args });
    this.wake();
  }

  onEvent(ev) {
    switch (ev?.ev) {
      case "connected":
        this.conn = { hello: ev.hello ?? {}, profiled: false, profile: undefined, focused: false };
        this.profiles = Array.isArray(ev.hello?.profiles) ? ev.hello.profiles : [];
        this.sent = null;
        this.holdUntil = 0;
        this.wake();
        break;
      case "disconnected":
        this.conn = null;
        this.sent = null;
        if (this.retried) {
          // Lost again before a show landed (a daemon that dies on show, a Chrome that hangs it).
          this.fail({ code: "browser" });
          break;
        }
        this.retried = true;
        this.holdUntil = this.now() + RETRY_MS;
        this.wake();
        break;
      case "frame":
        if (!acceptFrame(ev, { tab: this.tab })) break;
        this.layers = pushLayer(this.layers, ev);
        // The root staying put means an inner scroller. A still repeats the last screencast sy.
        if (!ev.still) this.scroll.frame(ev.sy, this.now());
        this.restarting = null;
        break;
      case "state":
        if (ev.tab === this.tab) this.applyState(ev);
        break;
      case "chrome":
        this.onChrome(ev);
        break;
      // dialog, select, filechooser and download: main.js (lib/reply.js's Asks, the download strip).
    }
  }

  onChrome(ev) {
    if (ev.state === "restarting" && RESTARTS.has(ev.reason)) {
      this.restarting = ev.reason;
      if (ev.reason !== "crash") return; // the daemon restarts and reloads the pages itself; `up` follows
      // The daemon brings Chrome back lazily: the next show (when someone looks) does it.
      this.sent = null;
      this.wake();
    } else if (ev.state === "up") {
      this.sent = null;
      this.wake();
    } else if (ev.state === "failed") {
      this.fail({ code: ev.code });
    }
  }

  // How long the pump still waits before reconnecting.
  holdMs() {
    return Math.max(0, this.holdUntil - this.now());
  }

  // Resolves when the pump has work.
  next() {
    if (this.dirty) {
      this.dirty = false;
      return Promise.resolve();
    }
    return new Promise((resolve) => { this.waiter = resolve; });
  }

  // Once per render that asked: whether the address input should take the keyboard.
  takeFocus() {
    const f = this.focusWanted;
    this.focusWanted = false;
    return f;
  }

  // One pass: profile and focus, then show or hide, links and user ops, then closed tabs. While a
  // failure shows, only the pause.
  async pump() {
    if (this.closed || !this.client) return;
    if (this.failure) {
      await this.pause();
      return;
    }
    if (!this.conn) {
      if (!this.needsDaemon()) return;
      try {
        await this.client.open(); // its hello comes back as `connected`, which wakes the pump
      } catch (e) {
        this.fail(e);
      }
      return;
    }
    const conn = this.conn;
    if (!(await this.syncProfile(conn))) return;
    if (!(await this.syncFocus(conn))) return;
    const remembered = this.wanted.tab ? this.tabs[this.wanted.tab]?.url : null;
    for (const step of nextOps({ wanted: this.wanted, sent: this.sent, link: this.link, queue: this.queue, remembered })) {
      if (!(await this.run(conn, step))) return;
    }
    for (const tab of [...this.forgets]) {
      try {
        await this.client.request("forget", { tab });
      } catch (e) {
        if (e?.dropped) return;
      }
      if (conn !== this.conn || this.closed) return;
      this.forgets.delete(tab);
    }
  }

  async close() {
    this.closed = true;
    await this.client?.close();
  }

  // --- inside ---

  wake() {
    const w = this.waiter;
    this.waiter = null;
    if (w) w();
    else this.dirty = true;
  }

  needsDaemon() {
    return Boolean((this.wanted.tab && this.wanted.vp) || this.link || this.queue.length);
  }

  // A failure stays until the person acts; then the page is shown again.
  clearFailure() {
    if (!this.failure) return false;
    this.failure = null;
    this.sent = null;
    return true;
  }

  fail(e) {
    if (this.closed || e?.dropped) return; // a lost connection: `disconnected` retries
    this.failure = { code: e?.code === "profile" ? "profile" : "browser" };
    this.restarting = null;
    this.wake(); // the pump pauses the page behind the message
  }

  // A failure hides the page behind its message: stop its stream, so a hidden panel or window
  // costs nothing. Retry (clearFailure) shows it again.
  async pause() {
    const conn = this.conn;
    if (!conn || !this.sent?.tab) return;
    try {
      await this.client.request("hide", {});
    } catch {
      return; // a lost connection pauses it anyway; anything else is asked again on the next wake
    }
    if (conn === this.conn) this.sent = { tab: null, vp: null };
  }

  switchTo(tab) {
    const r = this.tabs[tab];
    this.tab = tab;
    this.page = { ...BLANK, url: isHttp(r?.url) ? r.url : "", title: typeof r?.title === "string" ? r.title : "" };
    this.layers = [];
    this.scroll.reset();
    this.navUrl = null;
  }

  // On every connection, and when web.profile changes: pin one if none is chosen, send it. A
  // profile the daemon no longer knows falls back to Chrome's last used (or first), once.
  async syncProfile(conn) {
    const chosen = this.shared(PROFILE);
    if (conn.profiled && chosen === conn.profile) return true;
    const { lastUsed, profiles } = conn.hello;
    const pinned = profileToPin({ chosen, lastUsed, profiles });
    if (pinned) this.pin(pinned);
    let dir = pinned ?? (isSet(chosen) ? chosen : null);
    try {
      if (dir) await this.client.request("profile", { dir });
    } catch (e) {
      if (conn !== this.conn) return false;
      const again = e?.code === "profile" ? profileToPin({ chosen: null, lastUsed, profiles }) : null;
      if (!again || again === dir) {
        this.fail(e);
        return false;
      }
      this.pin(again);
      dir = again;
      try {
        await this.client.request("profile", { dir });
      } catch (e2) {
        if (conn === this.conn) this.fail(e2);
        return false;
      }
    }
    if (conn !== this.conn) return false;
    conn.profiled = true;
    conn.profile = dir ?? chosen;
    return true;
  }

  // A new connection starts unfocused in the daemon: say so only when the page holds the keyboard.
  // A refusal is logged and asked again on the next pass; it does not hold up the rest.
  async syncFocus(conn) {
    const on = this.pageFocused;
    if (conn.focused === on) return true;
    try {
      await this.client.request("focus", { on });
    } catch (e) {
      if (e?.dropped || conn !== this.conn || this.closed) return false; // `disconnected` follows
      this.log("focus", e);
      return true;
    }
    if (conn !== this.conn || this.closed) return false;
    conn.focused = on;
    return true;
  }

  pin(dir) {
    this.seenProfile = dir;
    this.setShared(PROFILE, dir);
  }

  // Sends one step; false stops the pass (it failed, or the connection changed under it).
  async run(conn, step) {
    const link = step.kind === "link" || (step.kind === "show" && step.args.nav);
    if (link && step.args.tab === this.tab) this.navUrl = { url: step.args.url, from: this.page.url };
    let r;
    try {
      r = await this.client.request(step.op, step.args);
    } catch (e) {
      if (conn !== this.conn || this.closed) return false;
      if (e?.code === "bad_request" && (step.kind === "link" || step.kind === "queue")) {
        if (this.navUrl?.url === step.args.url) this.navUrl = null;
        this.done(step, null);
        return true;
      }
      this.fail(e);
      return false;
    }
    if (conn !== this.conn || this.closed) return false;
    this.done(step, r);
    return true;
  }

  done(step, r) {
    if (step.kind === "show") {
      const { tab } = step.args;
      this.sent = { tab, vp: step.vp };
      this.retried = false;
      if (step.seq !== undefined) this.linkDone(step.seq);
      if (tab !== this.tab) return;
      this.applyState(r);
      if (this.focusOnShow) {
        this.focusOnShow = false;
        if (this.empty) this.focusWanted = true;
      }
    } else if (step.kind === "hide") {
      this.sent = { tab: null, vp: null };
    } else if (step.kind === "link") {
      this.linkDone(step.seq);
    } else if (step.kind === "queue") {
      this.queue = this.queue.filter((q) => q !== step.item);
      if (step.op === "refresh" && r?.copied === false) this.notify({ title: REFRESH_NOTHING, level: "info" });
    }
  }

  linkDone(seq) {
    this.navSeq = seq;
    this.storage?.setItem("navSeq", String(seq));
    if (this.link?.seq === seq) this.link = null;
  }

  applyState(s) {
    this.page = readPage(s);
    this.navUrl = settleNav(this.navUrl, this.page);
    const { url, title, popup } = this.page;
    if (!isHttp(url) || popup) return; // a login popup's address is not the tab's
    const prev = this.tabs[this.tab];
    if (prev?.url !== url || prev?.title !== title) {
      this.tabs = rememberTab(this.tabs, this.tab, { url, title }, this.now());
      this.save("tabs", this.tabs);
    }
    const recent = pushRecent(this.recent, url);
    if (recent.join("\n") !== this.recent.join("\n")) {
      this.recent = recent;
      this.save("recent", recent);
    }
  }

  save(key, value) {
    try {
      this.storage?.setItem(key, JSON.stringify(value));
    } catch {}
  }
}
