// web: a live headless-Chrome page in the side panel, one page per Herdr tab. The daemon
// (daemon/) renders the visible tab's page as frame files; lib/panel.js decides what to ask it,
// and ui/ draws the bar and the page area; lib/input.js turns the page area's pointer, wheel and
// keys into ops; lib/reply.js opens the page's dialogs, select lists, file pickers and the
// right-click menu; lib/clip.js lets a page's own copy reach the clipboard. This copy is the panel
// (no props); overlay copies of this mod get props().role (dialog, select, menu) and are only the
// view ui/overlays.js gives them.
import { View, div } from "gpui-kit";
import { v_flex, InputState } from "gpui-base";
import {
  props, checking, nextCommand, exec, settings, theme, shared, setShared, layout, focused, spaces, machines, window, keys,
  openOverlay, closeOverlay, notify, pickFiles, home, run,
} from "herdr";
import { Panel, viewport, isHttp } from "./lib/panel.js";
import { find, panelShown, wantedTab } from "./lib/view-state.js";
import { normalizeUrl } from "./lib/address.js";
import { defaultClient } from "./lib/runtime.js";
import { PageInput } from "./lib/input.js";
import { heldByHerdr } from "./lib/keys.js";
import { Asks } from "./lib/reply.js";
import { clipText } from "./lib/clip.js";
import { STRIP_MS, downloadNotice, revealable, chromeUrl, storedPx, profileMenu, profileActions } from "./lib/extras.js";
import { widthToggle } from "./lib/width.js";
import { bar } from "./ui/bar.js";
import { page } from "./ui/page.js";
import { overlayView } from "./ui/overlays.js";
import { ADDRESS_PLACEHOLDER } from "./ui/copy.js";

const BACKING = 'ObjC.import("AppKit"); $.NSScreen.mainScreen.backingScaleFactor';
const zoom = () => Number(settings().zoom) || 1;
const log = (where, e) => console.log(`web: ${where}: ${e?.message ?? e}`);

export default class Web extends View {
  init(_props, cx) {
    this.role = props()?.role ?? null;
    if (this.role) {
      this.overlay = overlayView(this.role, cx); // no daemon, no loops: props() in, shared out
      return;
    }
    this.size = null; // the page area, window px
    this.backing = null; // the screen's scale: no show before it is known
    this.active = Boolean(window()?.active);
    this.inputFocused = false;
    this.shownAddress = null;
    this.handle = cx.focus_handle(); // the page area's: keys go to the page while it holds them
    this.keylog = false; // web.keylog: the last key under the page (Task 14's accent check)
    this.lastKey = null;
    this.settling = false; // one settle timer at a time for the optimistic scroll
    this.focusLogged = false;
    this.download = null; // the download strip: {name, path} for STRIP_MS
    this.profilesOpen = false; // the profile menu's Popover (ui/bar.js)
    this.profileWrites = profileActions({ shared, setShared, checking });
    this.input = InputState.new({ placeholder: ADDRESS_PLACEHOLDER });
    this.input.on("focus", () => { this.inputFocused = true; });
    this.input.on("blur", () => { this.inputFocused = false; });
    this.input.on("submit", () => this.submit());
    const client = checking() ? null : defaultClient(cx);
    this.panel = new Panel({ client, storage: localStorage, shared, setShared, log, notify: (n) => notify(n) });
    this.pageInput = new PageInput({ send: (op, args) => this.panel.input(op, args), request: (op, args) => this.panel.ask(op, args), log });
    this.asks = new Asks({
      open: (spec) => openOverlay(spec),
      close: (id) => closeOverlay(id),
      answer: (op, args) => this.panel.post(op, args),
      lastSeq: shared("web.reply")?.seq,
      log,
    });
    if (checking()) return;
    this.readBacking(cx);
    // Each loop touches its cx before it acts: in a replaced build (hot reload) cx.notify()
    // throws, which ends the old loop there. A throw inside an iteration is logged and the loop
    // goes on, so one bad event can't stop the pump for good.
    // The event loop: every daemon event, then a redraw.
    cx.spawn(async (cx) => {
      for (;;) {
        const ev = await client.nextEvent();
        cx.notify();
        try {
          this.panel.onEvent(ev);
          this.extra(ev, cx);
          this.sync();
        } catch (e) {
          log("event", e);
        }
      }
    });
    // The pump: whenever something is wanted that was not sent. After a lost connection it
    // waits RETRY_MS first.
    cx.spawn(async (cx) => {
      for (;;) {
        await this.panel.next();
        const hold = this.panel.holdMs();
        if (hold > 0) await new Promise((resolve) => cx.timer.after(hold, () => resolve()));
        cx.notify();
        try {
          await this.panel.pump();
          this.sync();
        } catch (e) {
          log("pump", e);
        }
        cx.notify();
      }
    });
    // The window can hide, or the panel close, without this copy rendering: look every second.
    cx.timer.every(1000, (cx) => {
      try {
        this.watchWindow(cx);
      } catch (e) {
        log("window", e);
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        cx.notify();
        try {
          this.command(c);
        } catch (e) {
          log("command", e);
        }
      }
    });
  }

  async close() {
    if (this.role) return this.overlay?.close();
    await this.panel?.close();
  }

  // What should be live now: the visible tab at the page area's viewport. Wakes the pump on a change.
  // Render calls it on every frame, so it only reads what it needs.
  want() {
    if (!this.panel?.client) return;
    const root = layout();
    const tab = wantedTab({ root, focused: focused(), windowVisible: Boolean(window()?.visible) });
    const vp = viewport(this.size, zoom(), this.backing);
    this.panel.want({ tab, vp, panelShown: panelShown(root) });
  }

  watchWindow(cx) {
    const active = Boolean(window()?.active);
    if (active && !this.active) this.readBacking(cx); // it may be on another screen now
    this.active = active;
    this.want();
    this.panel.prune({ spaces: spaces(), machines: machines() }); // closed tabs: here, not on every render
    this.takeReplies(cx);
    // The page can lose the keyboard without this copy rendering. Logged once if it can't be read here.
    try {
      this.syncFocus();
    } catch (e) {
      if (!this.focusLogged) log("focus", e);
      this.focusLogged = true;
    }
  }

  // Tells the panel whether the page area holds the keyboard (it sends `focus` on a change). GPUI
  // keeps a window's focus while another app is in front, so the window must be active too.
  syncFocus() {
    this.panel.setFocus(this.handle.is_focused() && Boolean(window()?.active));
  }

  readBacking(cx) {
    cx.spawn(async () => {
      let b = 1;
      try {
        const r = await exec("/usr/bin/osascript", ["-l", "JavaScript", "-e", BACKING], { timeout: 5000 });
        const n = Number(r.stdout.trim());
        if (n >= 1 && n <= 4) b = n;
      } catch {}
      if (b === this.backing) return;
      this.backing = b;
      this.want();
    });
  }

  resized(size) {
    this.size = size;
    this.want();
  }

  // The address input follows the page unless it holds the keyboard.
  sync() {
    const address = this.panel.address;
    if (!this.inputFocused && address !== this.shownAddress) {
      this.shownAddress = address;
      this.input.set_value(address);
    }
    if (this.panel.takeFocus()) this.input.focus();
  }

  act(kind, url) {
    this.panel.act(kind, url);
  }

  go(url) {
    this.panel.act("nav", url);
    this.shownAddress = url;
    this.input.set_value(url);
  }

  submit() {
    const url = normalizeUrl(this.input.value());
    if (!url) return;
    this.go(url);
    // As in Chrome, Enter hands the keyboard to the page.
    if (this.panel.tab && !this.panel.empty) this.handle.focus();
    else this.input.blur();
  }

  focusAddress() {
    this.input.focus();
    this.input.set_selected_range({ start: 0, end: this.input.value().length });
  }

  // The keyboard for this copy: the page area when the tab has a page, the address input when not.
  focusPage() {
    if (this.panel.empty) this.focusAddress();
    else this.handle.focus();
  }

  // keys.json "mod:web" (web.address, web.reload, web.back, web.forward); "focus" from pane.go and
  // after a popup over this copy closes; web.keylog (no key) toggles the key line.
  command(c) {
    if (c === "address") this.focusAddress();
    else if (c === "focus") this.focusPage();
    else if (c === "keylog") this.keylog = !this.keylog;
    else if (c === "reload" || c === "back" || c === "forward") this.panel.act(c);
  }

  // --- the page's asks, downloads and the bar's extras ---

  // The daemon events the panel does not keep: dialog, select, menu, filechooser, clip and download.
  extra(ev, cx) {
    switch (ev?.ev) {
      case "dialog":
        this.asks.dialog(ev);
        break;
      case "select": {
        // A list for the page on screen only, right after a press there: it opens under the select
        // that was just clicked. Any other is answered -1 (lib/reply.js).
        const pressedAt = ev.tab === this.panel.inputTab ? this.panel.pressedAt(ev.tab) : null;
        this.asks.select(ev, { origin: this.origin, zoom: zoom(), area: this.size }, pressedAt);
        break;
      }
      case "menu": {
        // A right-click the page left to the browser: this mod's menu, at the press, only right
        // after a right press there (lib/reply.js). Any other is dropped.
        const press = ev.tab === this.panel.inputTab ? this.panel.lastPress(ev.tab) : null;
        this.asks.menu(ev, { origin: this.origin, zoom: zoom(), area: this.size }, press, this.panel.page);
        break;
      }
      case "filechooser":
        cx.spawn(async () => this.asks.files(ev, (o) => pickFiles(o)));
        break;
      case "clip": {
        // A page's own copy (a copy button): to the Mac's clipboard only right after the person
        // pressed or typed on that page (lib/clip.js); otherwise dropped. Its text is never logged.
        const text = clipText(ev, { inputTab: this.panel.inputTab, activatedAt: this.panel.activatedAt(ev.tab), now: Date.now() });
        if (text !== null) cx.write_to_clipboard(text);
        break;
      }
      case "download":
        this.downloaded(ev, cx);
        break;
    }
  }

  // An overlay's answer (shared web.reply), once: from render and the window timer. A menu pick
  // runs here, with that call's cx.
  takeReplies(cx) {
    const pick = this.asks?.reply(shared("web.reply"));
    if (!pick) return;
    try {
      this.runMenu(pick, cx);
    } catch (e) {
      log("menu", e);
    }
  }

  // A right-click menu row (lib/menu.js), for the page still on screen. The clipboard and the
  // spawned work use the cx of the call that took the pick, never a kept one.
  runMenu({ tab, action }, cx) {
    if (!action || tab !== this.panel.inputTab) return;
    if (action.kind === "nav") this.panel.act("nav", action.url);
    else if (action.kind === "chrome") this.openChrome(action.url, cx);
    else if (action.kind === "write") cx.write_to_clipboard(action.text);
    else if (action.kind === "local") this.local(action.local, tab, cx);
    else if (action.kind === "act") this.panel.act(action.act);
  }

  // A notice for every download; a finished one in ~/Downloads also gets the strip for STRIP_MS.
  downloaded(ev, cx) {
    const n = downloadNotice(ev);
    if (!n) return;
    notify(n);
    if (ev.state !== "done" || !revealable(ev.path, home())) return;
    const d = { name: n.body, path: ev.path };
    this.download = d;
    cx.timer.after(STRIP_MS, (cx) => {
      if (this.download !== d) return;
      this.download = null;
      cx.notify();
    });
  }

  // "Show in Finder": the download, selected in its folder.
  reveal(cx) {
    const path = this.download?.path;
    if (!revealable(path, home())) return;
    cx.spawn(async () => {
      try {
        const r = await exec("open", ["-R", path]);
        if (r.code !== 0) log("finder", r.stderr || `exit ${r.code}`);
      } catch (e) {
        log("finder", e);
      }
    });
  }

  closePopup() {
    const tab = this.panel.tab;
    if (tab) this.panel.post("closePopup", { tab });
  }

  get canWiden() {
    return Boolean(find(layout(), "panel"));
  }

  // ⤢: the panel at weight 3 (its px width kept in localStorage.narrowPx), or back to that width.
  widen() {
    const { resize, saveNarrowPx } = widthToggle(find(layout(), "panel"), storedPx(localStorage.getItem("narrowPx")));
    try {
      run("layout.resize", resize);
    } catch (e) {
      log("widen", e); // the width stays as it is
      return;
    }
    if (saveNarrowPx === undefined) return;
    try {
      localStorage.setItem("narrowPx", String(saveNarrowPx));
    } catch {}
  }

  get chromeUrl() {
    const p = this.panel;
    return chromeUrl(p.page, p.tab ? p.tabs[p.tab]?.url : null);
  }

  // ⤴: the page in the person's own Chrome.
  openInChrome(cx) {
    this.openChrome(this.chromeUrl, cx);
  }

  // An address in the person's own Chrome (⤴, the menu's "Open link in Chrome"): http(s) only,
  // nothing else ever goes to it.
  openChrome(url, cx) {
    if (!isHttp(url)) return;
    cx.spawn(async () => {
      try {
        const r = await exec("open", ["-a", "Google Chrome", url]);
        if (r.code !== 0) log("chrome", r.stderr || `exit ${r.code}`);
      } catch (e) {
        log("chrome", e);
      }
    });
  }

  // The chosen Chrome profile (pinned on connect), or null.
  get profile() {
    const dir = shared("web.profile");
    return typeof dir === "string" && dir !== "" ? dir : null;
  }

  // The profile menu (a Popover in ui/bar.js): its rows, and what picking one writes.
  get profileMenu() {
    return profileMenu({ profiles: this.panel.profiles, current: this.profile });
  }

  setProfilesOpen(open, cx) {
    this.profilesOpen = open;
    cx.notify();
  }

  pickProfile(dir, cx) {
    this.profileWrites.pick(dir);
    this.setProfilesOpen(false, cx);
  }

  refreshLogins(cx) {
    this.profileWrites.refresh();
    this.setProfilesOpen(false, cx);
  }

  // --- the page area's input (ui/page.js), every decision in lib/input.js ---

  // The page area's top left in window px, from the latest pointer event (Task 13's popups).
  get origin() {
    return this.pageInput?.origin ?? null;
  }

  press(button, e, cx) {
    if (!this.pageInput.press(this.panel.inputTab, button, e, zoom())) return;
    this.handle.focus();
    cx.stop_propagation();
    cx.notify();
  }

  release(button, e) {
    this.pageInput.release(this.panel.inputTab, button, e, zoom());
  }

  move(e) {
    this.pageInput.move(this.panel.inputTab, e, zoom());
  }

  windowMove(e) {
    this.pageInput.windowMove(this.panel.inputTab, e, zoom());
  }

  // The page moves at once (optimistic scroll, when its root scrolls); SETTLE_MS after the last
  // wheel it snaps back to where the newest frame says it is.
  wheel(e, cx) {
    const sent = this.pageInput.wheel(this.panel.inputTab, e, zoom());
    if (!sent) return;
    const p = this.panel;
    if (p.scroll.wheel(sent.dy, p.layers[p.layers.length - 1]?.sy, p.page.maxY, Date.now())) cx.notify();
    this.armSettle(cx);
  }

  // One timer, re-armed for as long as the gesture still waits to settle.
  armSettle(cx) {
    const wait = this.panel.scroll.wait(Date.now());
    if (this.settling || wait === null) return;
    this.settling = true;
    cx.timer.after(wait + 10, (cx) => {
      this.settling = false;
      if (this.panel.scroll.settle(Date.now())) cx.notify();
      this.armSettle(cx);
    });
  }

  keyDown(e, cx) {
    this.lastKey = { keystroke: e.keystroke, key: e.key, key_char: e.key_char };
    if (this.keylog) cx.notify();
    // Herdr's keymap runs these: its shortcuts, and mod:web's through nextCommand (command()).
    if (heldByHerdr(e.keystroke, keys(), shared("layout"))) return;
    const tab = this.panel.inputTab;
    const r = this.pageInput.key(tab, e);
    if (!r) return; // Herdr's
    cx.stop_propagation();
    if (r.local) this.local(r.local, tab, cx);
  }

  // translateKey's local actions.
  local(kind, tab, cx) {
    if (kind === "copy" || kind === "cut") {
      cx.spawn(async (cx) => {
        const text = await this.pageInput.copy(tab, { cut: kind === "cut" });
        if (text) cx.write_to_clipboard(text);
      });
    } else if (kind === "paste") {
      this.pageInput.paste(tab, cx.read_from_clipboard());
    } else if (kind === "address") {
      this.focusAddress();
    } else {
      this.panel.act(kind); // reload, back, forward
    }
  }

  render(cx) {
    if (this.role) return this.overlay ? this.overlay.render() : div();
    this.want();
    this.takeReplies(cx);
    this.syncFocus();
    const t = theme();
    return v_flex().id("web").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .child(bar(this, t))
      .child(page(this, t));
  }
}
