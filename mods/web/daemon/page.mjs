import crypto from "node:crypto";
import path from "node:path";
import { createEchoFilter, imageDims, slowGate } from "./frames.mjs";
import { WebError } from "./errors.mjs";
import { childTargets } from "./children.mjs";
import { popupRouter } from "./popups.mjs";
import { frontOf } from "./front.mjs";
import {
  SELECT_BINDING, SELECT_HOOK, CLIP_BINDING, CLIP_HOOK, MENU_BINDING, MENU_HOOK, applyOption, parseClip, parseMenu,
} from "./inject.mjs";

const STILL_MS = 150;
const SIZE_MS = 400; // how long a cast at a stale size is waited out
const MAX_DIM = 4096;
const MOUSE_TYPES = new Set(["mousePressed", "mouseReleased", "mouseMoved"]);
const MOUSE_BUTTONS = new Set(["none", "left", "middle", "right"]);
const KEY_TYPES = new Set(["keyDown", "rawKeyDown", "keyUp"]);
const MAX_OPTIONS = 500;
const MAX_LABEL = 200;
const MAX_TOKENS = 32; // select and file chooser tokens kept for answers; the oldest go first
export const READ_MS = 1000; // a page blocked on a JS dialog never answers Runtime.evaluate: stop waiting
const passkeyLogged = new WeakSet(); // the logs that said WebAuthn.enable failed: the daemon hands every page one
// The scripts every document of the page gets, each with its binding (inject.mjs).
const HOOKS = [[SELECT_BINDING, SELECT_HOOK], [CLIP_BINDING, CLIP_HOOK], [MENU_BINDING, MENU_HOOK]];

const now = () => performance.timeOrigin + performance.now();
const token = () => crypto.randomBytes(4).toString("hex");
const sha1 = (buf) => crypto.createHash("sha1").update(buf).digest("hex").slice(0, 12);

// An http(s) address, normalized; anything else is bad_request.
function webUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new WebError("bad_request", "invalid url"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new WebError("bad_request", "only http and https urls");
  return u.href;
}

// Never let NaN, Infinity or a non-number reach CDP.
const num = (v) => (Number.isFinite(v) ? v : 0);
const int = (v) => Math.trunc(num(v));
const shown = (url) => (url === "about:blank" ? "" : url);
// The blank page and the user-agent probe page every page starts through: not history to go back to.
const isStart = (url) => url === "about:blank" || url.startsWith("chrome://version");

/** `p`'s value, or `fallback` if it rejects or takes longer than `ms`. */
export function within(p, ms, fallback) {
  let timer;
  return Promise.race([
    Promise.resolve(p).catch(() => fallback),
    new Promise((r) => { timer = setTimeout(() => r(fallback), ms); }),
  ]).finally(() => clearTimeout(timer));
}

export function clampViewport({ width, height, dpr }) {
  const w = Math.max(100, Math.min(MAX_DIM, Math.round(Number(width) || 1024)));
  const h = Math.max(100, Math.min(MAX_DIM, Math.round(Number(height) || 768)));
  const d = Math.max(1, Math.min(4, Number(dpr) || 1));
  return { width: w, height: h, dpr: Math.round(d * 1000) / 1000 };
}

/**
 * One tab's page: its own CDP target, streaming JPEG screencast frames (plus a sharp PNG still
 * when motion stops) to whoever is attached. It takes input, navigates, keeps history and reports
 * `state` events while attached. JS dialogs, select lists and file choosers go to the mod.
 *
 * The page has one active surface: its own target, or the login popup (a window.open that keeps
 * its opener) while one is open. Streaming, input, copy, still capture and the scroll range all go
 * to the active surface; navigation, history, select lists and file choosers stay with the page.
 * Any other new window opens in the page itself.
 */
export async function openPage(browser, { tab, frames, log = () => {} }) {
  const router = popupRouter(browser);
  await router.ready;
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
  // Not `background: true`: the first screencast of a tab that never was in front came out at a
  // stale width (413.5 CSS px for 800). The new tab is in front for now: settle() puts it back.
  // A failed open closes the new tab, and Chrome then activates a neighbour, maybe a hidden page:
  // the front is settled on every path. (Not on a Chrome that died: nothing is in front any more.)
  const settle = async () => { if (!browser.dead) await frontOf(browser).settle(log); };
  let sessionId;
  try {
    ({ sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true }));
  } catch (e) {
    await browser.send("Target.closeTarget", { targetId }).catch(() => {});
    await settle();
    throw e;
  }
  const page = new Page(browser, { tab, targetId, sessionId, frames, log, router });
  try {
    await page.init();
  } catch (e) {
    await page.close().catch(() => {});
    await settle();
    throw e;
  }
  await settle();
  return page;
}

class Page {
  closed = false;

  #b;
  #frames;
  #log;
  #tag = crypto.randomBytes(6).toString("hex");
  #seq = 0;
  #emit = null;
  #vp = null;
  #scale = 0; // the device scale factor override; 0 keeps Chrome's own
  #attached = false;
  #focused = false; // a new page is unfocused: the slow rate applies until setFocus(true)
  #lastInputAt = 0;
  #lastDeliveredAt = 0;
  #lastSy = 0;
  #echo = createEchoFilter();
  #held = null; // newest cast frame the slow rate holds back
  #heldTimer = null;
  #stillTimer = null;
  #sized = true; // a cast at the viewport's size has arrived since the screencast (re)started
  #sizeTimer = null;
  #gen = 0; // bumped whenever the timers are cleared: a still begun before belongs to a session that is over
  #dirty = false; // a cast frame was delivered since the last still
  #writing = Promise.resolve();
  #unsubs = [];
  #own; // the page's own surface: {targetId, sessionId}
  #popup = null; // the login popup's surface, plus what to put back: {..., saved}
  #popupPending = null; // targetId of a popup being set up
  #blanks = new Set(); // new windows that are not login popups, waiting for their URL
  #router;
  #children; // the surfaces' out-of-process iframes and workers: they get #ua too
  #ua = null; // the page's user agent override, reused for popups
  #mainFrameId = null;
  #lastWheelReadAt = 0;
  #dialog = null; // the JS dialog the page is blocked on, until answered
  #dialogSid = null; // the session that raised it
  #chooser = null; // the newest file chooser event, held until shown
  #selects = new Map(); // token -> executionContextId of the page that asked
  #choosers = new Map(); // token -> backendNodeId of the file input
  #badLogged = new Set(); // the hooks whose bad payload was logged: once per page each
  #state = { url: "", title: "", loading: false, canBack: false, canForward: false, maxY: 0 };

  constructor(browser, { tab, targetId, sessionId, frames, log, router }) {
    this.#b = browser;
    this.#router = router;
    router.add(targetId, this);
    this.tab = tab;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.#own = { targetId, sessionId };
    this.#frames = frames;
    this.#log = log;
    this.#children = childTargets(browser, { override: () => this.#ua, log });
    // Only the active surface casts: frames on any other session are another page's to ack.
    this.#unsubs.push(browser.on("Page.screencastFrame", (p, sid) => {
      if (sid === this.#active.sessionId) this.#onFrame(p, sid);
    }));
    // Events of the active surface only: the page's, or the popup's while one is shown. A handler
    // may be async: its rejection goes to the log, never unhandled (a page lives for hours).
    const mine = (fn) => (p, sid) => {
      if (sid === this.#active.sessionId && !this.closed) Promise.resolve(fn(p)).catch((e) => this.#log(`event: ${e?.message ?? e}`));
    };
    this.#unsubs.push(
      browser.on("Page.frameNavigated", (p, sid) => {
        if (this.closed) return;
        // The page itself going somewhere else ends the login popup.
        if (sid === this.sessionId && this.#popup && !p.frame?.parentId) {
          this.closePopup()
            .catch((e) => this.#log(`popup close: ${e.message}`))
            .finally(() => { if (!this.closed) this.#onNavigated(p).catch((e) => this.#log(`navigated: ${e.message}`)); });
        } else if (sid === this.#active.sessionId) {
          this.#onNavigated(p).catch((e) => this.#log(`navigated: ${e?.message ?? e}`));
        }
      }),
      browser.on("Page.navigatedWithinDocument", mine((p) => this.#onSameDocument(p))),
      browser.on("Page.frameStartedLoading", mine((p) => this.#onLoading(p, true))),
      browser.on("Page.frameStoppedLoading", mine((p) => this.#onLoading(p, false))),
      // A dialog blocks its own surface, shown or not: it is answered on the session that raised it.
      browser.on("Page.javascriptDialogOpening", (p, sid) => { if (this.#isSurface(sid) && !this.closed) this.#onDialog(p, sid); }),
      browser.on("Page.javascriptDialogClosed", (_p, sid) => { if (this.#dialogSid === sid) this.#dialog = null; }),
      browser.on("Page.fileChooserOpened", mine((p) => this.#onChooser(p))),
      browser.on("Runtime.bindingCalled", mine((p) => this.#onBinding(p))),
      browser.on("Target.targetInfoChanged", ({ targetInfo }) => {
        if (!targetInfo || this.closed) return;
        if (targetInfo.targetId === this.#active.targetId) this.#onTargetInfo(targetInfo);
        else if (this.#blanks.has(targetInfo.targetId)) this.#onBlankInfo(targetInfo);
      }),
      browser.on("Target.targetCreated", ({ targetInfo }) => {
        if (targetInfo?.type === "page" && targetInfo.openerId === this.targetId && !this.closed) this.#onNewWindow(targetInfo);
      }),
      browser.on("Target.targetDestroyed", ({ targetId }) => this.#onTargetDestroyed(targetId)),
    );
  }

  get #active() {
    return this.#popup ?? this.#own;
  }

  #isSurface(sid) {
    return sid === this.sessionId || sid === this.#popup?.sessionId;
  }

  // To the active surface.
  #send(method, params) {
    return this.#b.send(method, params, this.#active.sessionId);
  }

  // To the page itself, whatever is shown.
  #sendOwn(method, params) {
    return this.#b.send(method, params, this.sessionId);
  }

  async init() {
    // First, so the first page the user loads already has the hooks and chooser interception.
    await this.#send("Page.enable");
    await this.#send("Runtime.enable");
    for (const [name] of HOOKS) await this.#send("Runtime.addBinding", { name });
    for (const [, source] of HOOKS) await this.#send("Page.addScriptToEvaluateOnNewDocument", { source });
    await this.#send("Page.setInterceptFileChooserDialog", { enabled: true });
    this.#ua = await userAgent((m, p) => this.#send(m, p)).catch((e) => {
      this.#log(`user agent probe failed: ${e.message}`);
      return null;
    });
    if (!this.#ua) this.#log("user agent not overridden: the page keeps HeadlessChrome");
    else await this.#send("Network.setUserAgentOverride", this.#ua).catch((e) => this.#log(`user agent override failed: ${e.message}`));
    await this.#noPasskeySheet(this.sessionId);
    // Before the first page the user loads, so its iframes and workers start paused and get #ua.
    await this.#children.watch(this.sessionId).catch((e) => this.#log(`children: ${e.message}`));
    await this.#send("Page.navigate", { url: "about:blank" }).catch(() => {});
    await this.#b.send("Target.setDiscoverTargets", { discover: true }).catch((e) => this.#log(`target discovery: ${e.message}`));
    this.#mainFrameId = (await this.#send("Page.getFrameTree").catch(() => null))?.frameTree?.frame?.id ?? null;
    // Whatever the probe navigations reported is not the page's state: it starts blank.
    this.#state = { url: "", title: "", loading: false, canBack: false, canForward: false, maxY: 0 };
  }

  state() {
    return { ...this.#state, popup: !!this.#popup };
  }

  // Navigation is sent without waiting for Chrome's reply: a beforeunload dialog holds
  // Page.navigate's reply until the person answers it, and that answer comes in a later op. A
  // failure goes to the log. A network error is not one: Chrome shows its own error page.
  async navigate(url) {
    this.#sendOwn("Page.navigate", { url: webUrl(url) }).catch((e) => this.#log(`navigate: ${e.message}`));
  }

  async back() {
    this.#history(-1).catch((e) => this.#log(`back: ${e.message}`));
  }

  async forward() {
    this.#history(1).catch((e) => this.#log(`forward: ${e.message}`));
  }

  async reload() {
    this.#sendOwn("Page.reload", { ignoreCache: false }).catch((e) => this.#log(`reload: ${e.message}`));
  }

  async #history(delta) {
    const { currentIndex, entries } = await this.#sendOwn("Page.getNavigationHistory");
    const e = entries[currentIndex + delta];
    if (e && !isStart(e.url)) await this.#sendOwn("Page.navigateToHistoryEntry", { entryId: e.id });
  }

  /**
   * One input op (mouse, wheel, key, text). The CDP call is made without waiting for Chrome's
   * reply, so input never queues behind a busy page; a failure goes to the log.
   */
  async input(req) {
    const { method, params } = inputCall(req);
    this.noteInput();
    if (!method) return;
    if (req.op === "wheel" && now() - this.#lastWheelReadAt >= 500) {
      // Content may have grown since load: look again while the user scrolls (at most every 500 ms).
      this.#lastWheelReadAt = now();
      this.#refreshMaxY().catch(() => {});
    }
    try {
      // An input sent to a login popup as it closes is lost with it: nothing to log.
      this.#send(method, params).catch((e) => { if (!e?.gone) this.#log(`input ${req.op}: ${e.message}`); });
    } catch (e) {
      this.#log(`input ${req.op}: ${e.message}`);
    }
  }

  async copy() {
    const { result } = await this.#send("Runtime.evaluate", {
      expression: `(() => { const a = document.activeElement; if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA") && typeof a.selectionStart === "number") return a.value.slice(a.selectionStart, a.selectionEnd); return String(getSelection()); })()`,
      returnByValue: true,
    });
    return typeof result?.value === "string" ? result.value : "";
  }

  async scrollY() {
    const { result } = await this.#send("Runtime.evaluate", { expression: "scrollY", returnByValue: true });
    return num(result?.value);
  }

  async scrollTo(y) {
    await this.#send("Runtime.evaluate", { expression: `scrollTo(0, ${num(y)})` });
  }

  /** Answers the page's pending JS dialog. A no-op when there is none. */
  async answerDialog({ accept, text } = {}) {
    if (!this.#dialog) return;
    const sid = this.#dialogSid;
    this.#dialog = null;
    const params = { accept: !!accept };
    if (typeof text === "string") params.promptText = text;
    await this.#b.send("Page.handleJavaScriptDialog", params, sid).catch((e) => this.#log(`dialog answer: ${e.message}`));
  }

  /** Applies option `index` to the <select> that sent `token`. -1 or an unknown token: nothing. */
  async chooseOption({ token: tk, index } = {}) {
    const contextId = this.#selects.get(tk);
    if (contextId === undefined || !Number.isInteger(index) || index < 0) return;
    this.#selects.delete(tk);
    await this.#sendOwn("Runtime.evaluate", { expression: applyOption(index), contextId })
      .catch((e) => this.#log(`select answer: ${e.message}`));
  }

  /** Answers the file chooser that sent `token`. `[]` cancels; unknown token: nothing. */
  async setFiles({ token: tk, paths } = {}) {
    if (!Array.isArray(paths) || !paths.every((p) => typeof p === "string" && path.isAbsolute(p))) {
      throw new WebError("bad_request", "file paths must be absolute");
    }
    const backendNodeId = this.#choosers.get(tk);
    if (backendNodeId === undefined) return;
    this.#choosers.delete(tk);
    if (this.#chooser?.token === tk) this.#chooser = null;
    if (!paths.length) return;
    await this.#sendOwn("DOM.setFileInputFiles", { files: paths, backendNodeId });
  }

  /** Closes the login popup, if one is open; the page comes back. */
  async closePopup() {
    const popup = this.#popup;
    if (!popup) return;
    await this.#b.send("Target.closeTarget", { targetId: popup.targetId }).catch(() => {});
    await this.#leavePopup(popup.targetId); // do not wait for the destroyed event
  }

  // A new window of the page. Login popups (they keep their opener) arrive paused through the
  // router, in adoptPopup; the rest opens in the page.
  #onNewWindow(info) {
    if (info.canAccessOpener === true) return;
    if (this.#popup || this.#popupPending) {
      // One popup at a time; anything else a script opens meanwhile is not wanted.
      this.#b.send("Target.closeTarget", { targetId: info.targetId }).catch(() => {});
      return;
    }
    if (/^https?:/.test(info.url ?? "")) {
      this.#openHere(info);
    } else {
      this.#blanks.add(info.targetId); // starts as about:blank: its URL comes with targetInfoChanged
    }
  }

  #onBlankInfo(info) {
    if (/^https?:/.test(info.url ?? "")) this.#openHere(info);
  }

  // A new window that is not a login popup: its address loads in the page, and the window goes.
  #openHere({ targetId, url }) {
    this.#blanks.delete(targetId);
    this.#b.send("Target.closeTarget", { targetId }).catch(() => {});
    this.navigate(url).catch((e) => this.#log(`new window: ${e.message}`));
  }

  #onTargetDestroyed(targetId) {
    this.#blanks.delete(targetId);
    if (this.#popupPending === targetId) this.#popupPending = null;
    if (this.#popup?.targetId === targetId && !this.closed) this.#leavePopup(targetId).catch((e) => this.#log(`popup closed: ${e.message}`));
  }

  /**
   * The router hands over a login popup, paused before its first request. Sets it up, runs it
   * (`resume`) and shows it in place of the page. Resolves true when the popup was taken.
   */
  async adoptPopup(sessionId, info, resume) {
    if (this.closed || this.#popup || this.#popupPending) {
      this.#b.send("Target.closeTarget", { targetId: info.targetId }).catch(() => {}); // one popup at a time
      return false;
    }
    this.#popupPending = info.targetId;
    try {
      await this.#enterPopup(sessionId, info, resume);
      return !!this.#popup;
    } catch (e) {
      this.#log(`popup: ${e.message}`);
      this.#b.send("Target.closeTarget", { targetId: info.targetId }).catch(() => {});
      return false;
    } finally {
      if (this.#popupPending === info.targetId) this.#popupPending = null;
    }
  }

  // Headless Chrome cannot show the passkey sheet, and a pending request otherwise blocks the
  // surface's input. With the domain enabled and no UI the request just waits for the site to give up.
  // A failure is said once per daemon, and the surface opens anyway.
  async #noPasskeySheet(sessionId) {
    await this.#b.send("WebAuthn.enable", { enableUI: false }, sessionId).catch((e) => {
      if (passkeyLogged.has(this.#log)) return;
      passkeyLogged.add(this.#log);
      this.#log(`passkey sheet: ${e.message}`);
    });
  }

  async #enterPopup(sessionId, info, resume) {
    const on = (m, p) => this.#b.send(m, p, sessionId);
    try {
      await on("Page.enable");
      if (this.#ua) await on("Network.setUserAgentOverride", this.#ua).catch((e) => this.#log(`popup user agent: ${e.message}`));
      await this.#noPasskeySheet(sessionId);
      await this.#children.watch(sessionId).catch((e) => this.#log(`popup children: ${e.message}`));
    } finally {
      await resume().catch(() => {}); // the popup's first request goes out only now
    }
    await on("Runtime.enable");
    const mainFrameId = (await on("Page.getFrameTree").catch(() => null))?.frameTree?.frame?.id ?? null;
    if (this.#popupPending !== info.targetId || this.closed) return; // it closed while we set it up
    const popup = { targetId: info.targetId, sessionId, saved: { state: this.#state, mainFrameId: this.#mainFrameId } };
    await this.#sendOwn("Page.stopScreencast").catch(() => {});
    const before = this.#active;
    this.#popup = popup;
    this.#mainFrameId = mainFrameId;
    this.#state = {
      url: /^https?:/.test(info.url ?? "") ? info.url : "", title: String(info.title ?? ""),
      loading: false, canBack: false, canForward: false, maxY: 0,
    };
    await this.#surfaceChanged(before);
    // The popup kept loading while it was set up: take its address as it is now.
    const now = (await this.#b.send("Target.getTargetInfo", { targetId: info.targetId }).catch(() => null))?.targetInfo;
    if (now) this.#onTargetInfo(now);
    this.#emitState();
    await this.#readState();
  }

  async #leavePopup(targetId) {
    const popup = this.#popup;
    if (!popup || popup.targetId !== targetId) return;
    this.#popup = null;
    this.#state = popup.saved.state;
    this.#mainFrameId = popup.saved.mainFrameId;
    await this.#surfaceChanged(popup);
    this.#emitState();
    await this.#readState();
  }

  // History and scroll range read again, then a state event. A page blocked on a JS dialog answers
  // only once the dialog is answered, which can be a later op of the same connection (closePopup is
  // an op): the event goes out when the reads land, and nobody waits for them beyond READ_MS.
  #readState() {
    return within(Promise.all([this.#readHistory(), this.#readPage()]).then(() => this.#emitState()), READ_MS);
  }

  // The active surface changed: the screencast moves to it, sized to the viewer.
  // `before` is the surface that was active: it stops being focused, the new one is the one in
  // front when the page is shown, and a hidden page keeps Chrome's front tab where it was.
  async #surfaceChanged(before) {
    this.#echo = createEchoFilter();
    this.#clearTimers();
    this.#dirty = false;
    if (this.closed) return;
    if (this.#attached) {
      this.#b.send("Emulation.setFocusEmulationEnabled", { enabled: false }, before.sessionId).catch(() => {});
      await this.#show(this.#active);
    } else {
      await this.#hide(this.#active); // a window opened by a hidden page must not come to the front
    }
    if (!this.#vp) return;
    await this.#applyViewport();
    if (this.#attached) await this.#restartScreencast();
  }

  #onDialog({ type, message, defaultPrompt }, sid) {
    this.#dialog = {
      ev: "dialog", tab: this.tab, type: String(type ?? "alert"),
      message: String(message ?? ""), defaultPrompt: String(defaultPrompt ?? ""),
    };
    this.#dialogSid = sid;
    if (this.#attached && this.#emit) this.#emit(this.#dialog);
  }

  #onChooser({ mode, backendNodeId }) {
    if (!Number.isInteger(backendNodeId)) return;
    const tk = token();
    remember(this.#choosers, tk, backendNodeId);
    this.#chooser = { ev: "filechooser", tab: this.tab, token: tk, multiple: mode === "selectMultiple" };
    if (this.#attached && this.#emit) this.#emit(this.#chooser);
  }

  #onBinding({ name, payload, executionContextId }) {
    if (name === CLIP_BINDING) return this.#onClip(payload);
    if (name === MENU_BINDING) return this.#onMenu(payload);
    if (name !== SELECT_BINDING) return;
    const ev = parseSelect(payload);
    if (!ev) {
      this.#log("select: ignored a bad payload from the page");
      return;
    }
    if (!this.#attached || !this.#emit) return; // not shown: nobody can click the list
    const tk = token();
    remember(this.#selects, tk, executionContextId);
    this.#emit({ ev: "select", tab: this.tab, token: tk, ...ev });
  }

  // A page's own copy (a copy button, execCommand). Its text is the person's clipboard: never
  // logged, not even from a bad payload. A page that is not shown is not the one they act on.
  #onClip(payload) {
    const clip = parseClip(payload);
    if (!clip) return this.#badPayload("clip");
    if (!this.#attached || !this.#emit) return;
    this.#emit({ ev: "clip", tab: this.tab, text: clip.text });
  }

  // A right-click the page left to the browser: the mod shows its own menu, if the person just
  // pressed there. The token names that menu; nothing comes back for it.
  #onMenu(payload) {
    const menu = parseMenu(payload);
    if (!menu) return this.#badPayload("menu");
    if (!this.#attached || !this.#emit) return;
    this.#emit({ ev: "menu", tab: this.tab, token: token(), ...menu });
  }

  // A page can call a hook's binding with anything, as often as it likes: said once per page.
  #badPayload(what) {
    if (this.#badLogged.has(what)) return;
    this.#badLogged.add(what);
    this.#log(`${what}: ignored a bad payload from the page`);
  }

  // A dialog or file chooser that came while the page was not shown goes out now.
  #replayPending() {
    if (this.#dialog) this.#emit(this.#dialog);
    if (this.#chooser) this.#emit(this.#chooser);
  }

  #emitState() {
    if (this.closed || !this.#attached || !this.#emit) return;
    this.#emit({ ev: "state", tab: this.tab, ...this.state() });
  }

  async #readHistory() {
    try {
      const { currentIndex, entries } = await this.#send("Page.getNavigationHistory");
      this.#state.canBack = entries.slice(0, currentIndex).some((e) => !isStart(e.url));
      this.#state.canForward = currentIndex < entries.length - 1;
    } catch (e) {
      this.#log(`history: ${e.message}`);
    }
  }

  async #readPage() {
    try {
      const r = (await this.#send("Runtime.evaluate", { expression: PAGE_INFO, returnByValue: true })).result?.value;
      if (Array.isArray(r)) {
        this.#state.maxY = Math.max(0, Math.round(num(r[0])));
        if (typeof r[1] === "string") this.#state.title = r[1];
      }
    } catch (e) {
      this.#log(`page info: ${e.message}`);
    }
  }

  // Re-read the scroll range; a state event only when it changed.
  async #refreshMaxY() {
    if (this.closed) return;
    const before = this.#state.maxY;
    await this.#readPage();
    if (this.#state.maxY !== before) this.#emitState();
  }

  #onSameDocument({ frameId, url }) {
    if (this.#mainFrameId && frameId !== this.#mainFrameId) return;
    if (typeof url === "string") this.#state.url = shown(url);
    return this.#readHistory().then(() => this.#readPage()).then(() => this.#emitState());
  }

  async #onNavigated({ frame }) {
    if (!frame || frame.parentId) return;
    this.#mainFrameId = frame.id;
    // A failed load is Chrome's error page: show the address that was asked for.
    this.#state.url = shown(frame.unreachableUrl ?? frame.url);
    // The old page's title and scroll range are not the new page's.
    this.#state.title = "";
    this.#state.maxY = 0;
    await this.#readHistory();
    this.#emitState();
  }

  async #onLoading({ frameId }, loading) {
    if (this.#mainFrameId && frameId !== this.#mainFrameId) return;
    this.#state.loading = loading;
    if (loading) {
      this.#emitState();
      return;
    }
    await Promise.all([this.#readHistory(), this.#readPage()]);
    this.#emitState();
  }

  #onTargetInfo({ title, url }) {
    const next = { ...this.#state };
    if (typeof title === "string") next.title = title;
    if (/^https?:/.test(url ?? "")) next.url = url;
    if (next.title === this.#state.title && next.url === this.#state.url) return;
    this.#state = next;
    this.#emitState();
  }

  async attach(emit, vp) {
    this.#emit = emit;
    this.#vp = clampViewport(vp);
    this.#attached = true;
    // Before the awaits below: a cast the previous session's screencast sends late is checked
    // against this viewport like any other, never delivered as if a sized one had come.
    this.#sized = this.#scale !== 0;
    this.#echo = createEchoFilter(); // the new viewer has nothing yet: its first frame must land
    this.#clearTimers();
    await this.#show(this.#active);
    await this.#applyViewport();
    await this.#restartScreencast();
    this.#replayPending();
  }

  async detach() {
    this.#attached = false;
    this.#clearTimers();
    await this.#send("Page.stopScreencast").catch(() => {});
    await this.#hide(this.#active);
  }

  // A shown surface is the tab in front and focused. Chrome has it first, then the screencast.
  async #show(surface) {
    const front = frontOf(this.#b);
    // A login popup is a window of its own, always in front there (and activating it right after
    // the parking tab crashed Chrome in a probe): the tabs of the main window go behind it instead.
    const shown = surface === this.#own
      ? front.show(this.#tag, surface.targetId, this.#log, () => this.#backInFront())
      : front.hide(this.#tag, this.#log);
    await Promise.all([shown, this.#focusEmulation(surface, true)]);
  }

  // Another tab was in front (a page being opened), and the Front put this shown page back there.
  // Chrome then sizes the surface anew from its window, under the override: its casts come out at
  // the window's shape (403x602 px for an 800x600 viewport), for as long as the override is not
  // sent again, although the page still lays out at the viewport. Casts are checked again from
  // now on, and the override and the screencast start over, as on attach.
  #backInFront() {
    if (this.closed || !this.#attached || this.#popup || !this.#vp) return;
    this.#sized = this.#scale !== 0;
    this.#clearTimers();
    const gen = this.#gen;
    this.#applyViewport()
      .then(() => { if (gen === this.#gen && this.#attached && !this.closed) return this.#restartScreencast(); })
      .catch((e) => this.#log(`size: ${e?.message ?? e}`));
  }

  // A hidden surface is a background tab: not focused, and not the tab in front.
  async #hide(surface) {
    const front = frontOf(this.#b);
    const hidden = front.hide(this.#tag, this.#log);
    await Promise.all([hidden, this.#focusEmulation(surface, false)]);
  }

  // A page blocked on a JS dialog answers only once the dialog is answered: stop waiting, as
  // #applyViewport does. The send still goes through.
  #focusEmulation(surface, enabled) {
    return within(this.#b.send("Emulation.setFocusEmulationEnabled", { enabled }, surface.sessionId).catch(() => {}), READ_MS);
  }

  async resize(vp) {
    this.#vp = clampViewport(vp);
    await this.#applyViewport();
    if (this.#attached) {
      this.#echo = createEchoFilter();
      this.#clearTimers();
      await this.#restartScreencast();
    }
    // A JS dialog blocks the read; the state event still goes out once it lands.
    await within(this.#refreshMaxY(), READ_MS);
  }

  /**
   * The device scale factor every surface renders at: 0 for Chrome's own (its
   * --force-device-scale-factor), or another scale tried in place (pages.mjs). Applied with the
   * next attach or resize.
   */
  setScale(dsf) {
    this.#scale = Number.isFinite(dsf) && dsf > 0 ? dsf : 0;
  }

  setFocus(on) {
    this.#focused = !!on;
    if (this.#focused && this.#held) this.#flushHeld();
  }

  noteInput() {
    this.#lastInputAt = now();
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    const wasShown = this.#attached;
    this.#attached = false;
    // Closing the tab in front makes Chrome activate a neighbor, which would then show (and not
    // throttle) a hidden page: park first, through the queue.
    if (wasShown && !this.#b.dead) await frontOf(this.#b).hide(this.#tag, this.#log);
    else frontOf(this.#b).forget(this.#tag);
    this.#clearTimers();
    for (const off of this.#unsubs) off();
    this.#unsubs = [];
    this.#children.close();
    const others = [this.#popup?.targetId, this.#popupPending, ...this.#blanks].filter(Boolean);
    this.#router.remove(this.targetId);
    this.#popup = null;
    this.#popupPending = null;
    this.#blanks.clear();
    for (const targetId of others) await this.#b.send("Target.closeTarget", { targetId }).catch(() => {});
    await this.#b.send("Target.closeTarget", { targetId: this.targetId }).catch(() => {});
    await this.#writing.catch(() => {});
    await this.#frames.drop(this.#tag);
  }

  #clearTimers() {
    this.#gen++;
    clearTimeout(this.#heldTimer);
    clearTimeout(this.#stillTimer);
    clearTimeout(this.#sizeTimer);
    this.#held = null;
  }

  // innerWidth/innerHeight become the viewer's CSS size, at any width: a metrics override on the
  // active surface (each surface keeps its own). Never Browser.setWindowBounds: headless Chrome
  // keeps a window at least 500 CSS px wide, and a window resize lands after the override (both
  // are async), so the cast goes back to the window's size, or stops. Chrome answers only once the
  // renderer has the override, which a page blocked on a JS dialog never does until it is
  // answered: the show or resize goes on without the answer.
  async #applyViewport() {
    const { width, height } = this.#vp;
    const set = this.#send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: this.#scale, mobile: false })
      .catch((e) => this.#log(`viewport: ${e.message}`));
    await within(set, READ_MS);
  }

  async #restartScreencast() {
    const { width, height, dpr } = this.#vp;
    this.#sized = this.#scale !== 0;
    clearTimeout(this.#sizeTimer);
    // No cast at the right size within SIZE_MS: set the override again (it makes Chrome cast anew),
    // take a still now, and accept whatever comes. A static page never stays blank.
    const gen = this.#gen;
    if (!this.#sized) this.#sizeTimer = setTimeout(() => {
      if (this.#sized || this.closed || !this.#attached) return;
      this.#sized = true;
      this.#dirty = true;
      this.#applyViewport().then(() => this.#takeStill(gen)).catch((e) => this.#log(`size: ${e.message}`));
    }, SIZE_MS);
    await this.#send("Page.stopScreencast").catch(() => {});
    await this.#send("Page.startScreencast", {
      format: "jpeg",
      quality: 80,
      everyNthFrame: 1,
      // Never below the surface: Chrome ceils it (841 px for 700 x 1.2), and a lower max makes it
      // rescale every frame by a fraction of a pixel, which blurs the page.
      maxWidth: Math.ceil(width * dpr) + 2,
      maxHeight: Math.ceil(height * dpr) + 2,
    });
  }

  #onFrame(p, sid) {
    // Ack first, before anything is written: Chrome sends the next frame on the ack.
    this.#b.send("Page.screencastFrameAck", { sessionId: p.sessionId }, sid).catch(() => {});
    if (this.closed || !this.#attached) return;
    const md = p.metadata ?? {};
    // The first casts of a tab that came back from the background can be at a stale size (401 CSS
    // px for 800, although their metadata says 800): Chrome resizes the surface after the override. They never reach the panel; the
    // size timer (see #restartScreencast) guarantees the page is not left blank.
    // (Not while an in-place scale is tried: pages.mjs judges it by the size of the frames it gets.)
    if (!this.#sized) {
      const d = imageDims(Buffer.from(p.data, "base64"));
      if (d && (Math.abs(d.w / this.#vp.dpr - this.#vp.width) > 2 || Math.abs(d.h / this.#vp.dpr - this.#vp.height) > 2)) return;
      this.#sized = true;
      clearTimeout(this.#sizeTimer);
    }
    this.#lastSy = md.scrollOffsetY ?? 0;
    const frame = { buf: Buffer.from(p.data, "base64"), md };
    const gate = slowGate({ now: now(), focused: this.#focused, lastInputAt: this.#lastInputAt, lastDeliveredAt: this.#lastDeliveredAt });
    if (gate.deliver) {
      clearTimeout(this.#heldTimer);
      this.#held = null;
      this.#deliverCast(frame);
      return;
    }
    this.#held = frame; // the newest one wins
    clearTimeout(this.#heldTimer);
    this.#heldTimer = setTimeout(() => this.#flushHeld(), gate.waitMs);
  }

  #flushHeld() {
    clearTimeout(this.#heldTimer);
    const frame = this.#held;
    this.#held = null;
    if (frame && !this.closed && this.#attached) this.#deliverCast(frame);
  }

  #deliverCast({ buf, md }) {
    if (!this.#echo.cast(sha1(buf))) return;
    this.#lastDeliveredAt = now();
    this.#write({ buf, ext: "jpg", ...this.#cssSize(buf, md.deviceWidth, md.deviceHeight), sy: md.scrollOffsetY ?? 0, still: false });
    this.#dirty = true;
    clearTimeout(this.#stillTimer);
    const gen = this.#gen;
    this.#stillTimer = setTimeout(() => this.#takeStill(gen).catch((e) => this.#log(`still: ${e.message}`)), STILL_MS);
  }

  // `gen`: the session the still was asked for. A detach, attach, resize or surface change since
  // (they all clear the timers) ends it, before or during the capture: the still is not delivered.
  async #takeStill(gen) {
    if (this.closed || !this.#attached || !this.#dirty || gen !== this.#gen) return;
    this.#dirty = false;
    let data;
    try {
      ({ data } = await this.#send("Page.captureScreenshot", { format: "png", fromSurface: true, optimizeForSpeed: true }));
    } catch (e) {
      if (e?.gone) return; // its surface went away during the capture (a login popup closing): nothing to show
      throw e;
    }
    if (this.closed || !this.#attached || gen !== this.#gen) return;
    const buf = Buffer.from(data, "base64");
    if (!this.#echo.still(sha1(buf))) return;
    this.#write({ buf, ext: "png", ...this.#cssSize(buf, this.#vp.width, this.#vp.height), sy: this.#lastSy, still: true });
  }

  // A frame's size in CSS px is its own pixels over the dpr, so the mod draws it 1:1 at zoom = dpr.
  // A cast and a still of one page differ by up to 1 CSS px, which the mod's layers allow.
  #cssSize(buf, fw, fh) {
    const d = imageDims(buf);
    return d ? { w: d.w / this.#vp.dpr, h: d.h / this.#vp.dpr } : { w: fw, h: fh };
  }

  #write({ buf, ext, w, h, sy, still }) {
    const seq = ++this.#seq;
    const emit = this.#emit;
    this.#writing = this.#writing.then(async () => {
      if (this.closed) return;
      let path;
      try {
        path = await this.#frames.write(this.#tag, ext, buf);
      } catch (e) {
        this.#log(`frame write failed: ${e.code ?? e.message}`);
        return;
      }
      if (this.closed || !this.#attached || emit !== this.#emit) return;
      emit({ ev: "frame", tab: this.tab, path, seq, w, h, sy, still });
    });
  }
}

// Keep a token map small: the oldest entry goes when it is full.
function remember(map, key, value) {
  map.set(key, value);
  while (map.size > MAX_TOKENS) map.delete(map.keys().next().value);
}

// The page's own words, never trusted: bad JSON or shape is null; lists and labels are capped.
function parseSelect(payload) {
  let p;
  try { p = JSON.parse(payload); } catch { return null; }
  if (!p || typeof p !== "object" || !Array.isArray(p.options)) return null;
  const r = p.rect && typeof p.rect === "object" ? p.rect : {};
  return {
    options: p.options.slice(0, MAX_OPTIONS).map((o) => ({
      label: String(o?.label ?? "").slice(0, MAX_LABEL),
      disabled: !!o?.disabled,
    })),
    selected: int(p.selected),
    rect: { x: num(r.x), y: num(r.y), w: num(r.w), h: num(r.h) },
  };
}

// [scroll range, title]. The range is 0 when the root does not scroll (overflow hidden or clip;
// html's overflow, or body's when html leaves it visible, is what the viewport uses).
const PAGE_INFO = `(() => {
  const de = document.documentElement;
  let o = getComputedStyle(de).overflowY;
  if (o === "visible" && document.body) o = getComputedStyle(document.body).overflowY;
  const range = o === "hidden" || o === "clip" ? 0 : Math.max(0, de.scrollHeight - innerHeight);
  return [range, document.title];
})()`;

// The CDP call for one input op, or {} when there is nothing to send. Throws bad_request.
function inputCall(req) {
  const modifiers = int(req?.modifiers);
  switch (req?.op) {
    case "mouse":
      if (!MOUSE_TYPES.has(req.type)) throw new WebError("bad_request", "bad mouse type");
      return {
        method: "Input.dispatchMouseEvent",
        params: {
          type: req.type, x: num(req.x), y: num(req.y),
          button: MOUSE_BUTTONS.has(req.button) ? req.button : "none",
          buttons: int(req.buttons), clickCount: int(req.clickCount), modifiers,
        },
      };
    case "wheel":
      return {
        method: "Input.dispatchMouseEvent",
        params: { type: "mouseWheel", x: num(req.x), y: num(req.y), deltaX: num(req.dx), deltaY: num(req.dy), modifiers },
      };
    case "key": {
      if (!KEY_TYPES.has(req.type)) throw new WebError("bad_request", "bad key type");
      const params = { type: req.type, modifiers };
      for (const k of ["key", "code", "text", "unmodifiedText"]) if (typeof req[k] === "string") params[k] = req[k];
      if (Number.isInteger(req.keyCode)) params.windowsVirtualKeyCode = params.nativeVirtualKeyCode = req.keyCode;
      if (Array.isArray(req.commands) && req.commands.every((c) => typeof c === "string")) params.commands = req.commands;
      return { method: "Input.dispatchKeyEvent", params };
    }
    case "text":
      return typeof req.text === "string" && req.text ? { method: "Input.insertText", params: { text: req.text } } : {};
    default:
      throw new WebError("bad_request", "unknown input op");
  }
}

// The target's own UA defaults read on a local page, HeadlessChrome swapped for Chrome. null if
// they can't be read (never a UA without its client-hint metadata).
const PROBE = `(async () => {
  const d = navigator.userAgentData;
  if (!d) return null;
  const he = await d.getHighEntropyValues(["brands", "fullVersionList", "platform", "platformVersion",
    "architecture", "bitness", "model", "mobile", "wow64", "formFactors"]);
  return { ua: navigator.userAgent, he };
})()`;

async function userAgent(send) {
  await send("Page.navigate", { url: "chrome://version/" });
  const probe = (await send("Runtime.evaluate", { expression: PROBE, returnByValue: true, awaitPromise: true })).result?.value;
  const he = probe?.he;
  if (!he?.brands?.length || typeof probe.ua !== "string") return null;
  const swap = (list) => (Array.isArray(list) ? list : []).map((b) => (b.brand === "HeadlessChrome" ? { ...b, brand: "Google Chrome" } : b));
  const meta = {
    brands: swap(he.brands), platform: he.platform ?? "", platformVersion: he.platformVersion ?? "",
    architecture: he.architecture ?? "", model: he.model ?? "", mobile: Boolean(he.mobile),
  };
  if (he.fullVersionList?.length) meta.fullVersionList = swap(he.fullVersionList);
  if (typeof he.bitness === "string") meta.bitness = he.bitness;
  if (typeof he.wow64 === "boolean") meta.wow64 = he.wow64;
  if (Array.isArray(he.formFactors)) meta.formFactors = he.formFactors;
  return { userAgent: probe.ua.replace("HeadlessChrome", "Chrome"), userAgentMetadata: meta };
}
