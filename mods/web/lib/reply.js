// Page asks and their answers, apart from Herdr. The panel copy opens a dialog for a page's JS
// dialog, a popup list for a <select> and a popup menu for a right-click (copies of this mod,
// ui/overlays.js), and the system file picker for a file chooser. The overlay copies answer
// through shared("web.reply"), which the panel reads in render and takes once per seq
// (takeReply). Asks keeps what is open, so only the answer to the overlay showing now reaches the
// daemon, or, for the menu, the panel copy. Imports nothing from herdr or gpui.
import { DIALOG_TITLE, LEAVE_TITLE, OK, CANCEL, LEAVE, STAY } from "../ui/copy.js";
import { menuItems } from "./menu.js";

export const MAX_OPTIONS = 500; // the daemon's caps, again: the page wrote these
export const MAX_LABEL = 200;
export const MAX_MESSAGE = 4000; // a page dialog's text, as rendered
export const ROW = 26; // a select option's row, and a menu row, px
export const SEPARATOR_H = 9; // a menu separator: a 1 px line, 4 px above and below
export const MENU_W = 200;
export const REOPEN_MS = 2000; // a replay of the open dialog this long after it opened opens it again
export const PRESS_MS = 1000; // a select list or the menu opens only this soon after a press this panel sent
export const DIALOG_BURST = 3; // a tab's dialogs this close together (BURST_MS)...
export const BURST_MS = 5000;
export const QUIET_MS = 10000; // ...and the next ones are answered Cancel, with no overlay, this long
const PAD = 4; // the select list's padding, top and bottom
const MIN_W = 160;
const MAX_W = 420;
const MAX_H = 320;
const LIMIT = 100000; // CSS px: anything past this is the page making things up
const DIALOG_W = 420;
const DIALOG_H = 200;
const PROMPT_H = 250;

const isSet = (s) => typeof s === "string" && s !== "";
const isPoint = (p) => Number.isFinite(p?.x) && Number.isFinite(p?.y);
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const px = (v) => (Number.isFinite(v) ? clamp(v, -LIMIT, LIMIT) : 0);

// A seq newer than the reply already there, even if the clock went back or two answers share a ms.
export function nextSeq(prev, now) {
  const last = Number.isFinite(prev?.seq) ? prev.seq : 0;
  return Math.max(Number(now) || 0, last + 1);
}

// shared("web.reply"): {seq, kind, ...fields}. prev: the reply there now.
export function newReply(kind, fields, now, prev = null) {
  return { ...fields, seq: nextSeq(prev, now), kind };
}

// The reply when it is newer than the last one taken, else null.
export function takeReply(reply, lastSeq) {
  if (!reply || typeof reply !== "object" || !Number.isFinite(reply.seq)) return null;
  return reply.seq > (Number(lastSeq) || 0) ? reply : null;
}

// The page's selected index (it says what it likes) inside [-1, count).
export function clampSelected(selected, count) {
  if (!Number.isInteger(selected) || !(count > 0)) return -1;
  return clamp(selected, -1, count - 1);
}

// The next option after `from` (step 1) or before it (step -1) that can be picked, or -1.
export function nextEnabled(options, from, step) {
  for (let i = from + step; i >= 0 && i < (options?.length ?? 0); i += step) {
    if (!options[i]?.disabled) return i;
  }
  return -1;
}

// A page dialog's title and buttons, in order (the last one is the default).
export function dialogChoices(type) {
  if (type === "alert") return { title: DIALOG_TITLE, buttons: [{ label: OK, accept: true }] };
  if (type === "beforeunload") return { title: LEAVE_TITLE, buttons: [{ label: STAY, accept: false }, { label: LEAVE, accept: true }] };
  return { title: DIALOG_TITLE, buttons: [{ label: CANCEL, accept: false }, { label: OK, accept: true }] };
}

// Where a popup of width x height (written px) opens, in window px: under `rect` (above it when it
// fits there and not below), inside the page area. rect: CSS px in the page, maybe written by the
// page; origin: the page area's top left; area: its size (window px, or null when unknown). With
// no origin yet, at the pointer, which has just clicked there.
function placePopup({ origin, rect, zoom, area, width, height }) {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const r = { x: px(rect?.x), y: px(rect?.y), w: Math.max(0, px(rect?.w)), h: Math.max(0, px(rect?.h)) };
  if (!isPoint(origin)) return { at: "pointer", width, height };
  const right = area?.width > 0 ? origin.x + area.width : Infinity;
  const bottom = area?.height > 0 ? origin.y + area.height : Infinity;
  let y = origin.y + (r.y + r.h) * z;
  const above = origin.y + r.y * z - height * z;
  if (y + height * z > bottom && above >= origin.y) y = above;
  const x = clamp(origin.x + r.x * z, origin.x, Math.max(origin.x, right - width * z));
  y = clamp(y, origin.y, Math.max(origin.y, bottom - height * z));
  return { at: { x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)) }, width, height };
}

// A <select>'s list: under the select, at its width (160 to 420 px), one row per option.
export function selectPopup({ origin, rect, zoom, area, count }) {
  const n = clamp(Number.isInteger(count) ? count : 1, 1, MAX_OPTIONS);
  const width = Math.round(clamp(Math.max(0, px(rect?.w)), MIN_W, MAX_W));
  const height = Math.min(MAX_H, n * ROW + 2 * PAD);
  return placePopup({ origin, rect, zoom, area, width, height });
}

// The right-click menu: at the press's point (CSS px in the page), placed as a select's list is
// for a zero-size rect there, so it opens under the pointer and stays inside the page area. Not
// where the page said: its coordinates are wrong inside iframes.
export function menuPopup({ origin, point, zoom, area, items }) {
  const list = Array.isArray(items) ? items : [];
  const separators = list.filter((i) => i?.separator).length;
  const height = Math.min(MAX_H, (list.length - separators) * ROW + separators * SEPARATOR_H + 2 * PAD);
  return placePopup({ origin, rect: { x: point?.x, y: point?.y, w: 0, h: 0 }, zoom, area, width: MENU_W, height });
}

function readOptions(options) {
  return (Array.isArray(options) ? options : []).slice(0, MAX_OPTIONS).map((o) => ({
    label: String(o?.label ?? "").slice(0, MAX_LABEL),
    disabled: Boolean(o?.disabled),
  }));
}

const sameDialog = (a, b) => a.tab === b.tab && a.type === b.type && a.message === b.message && a.defaultPrompt === b.defaultPrompt;

export class Asks {
  // open(spec) -> overlay id; close(id); answer(op, args): goes to the daemon (the panel's queue).
  // lastSeq: the web.reply already there when the panel started, never sent.
  constructor({ open, close, answer, lastSeq = 0, now = Date.now, log = () => {} }) {
    this.open = open;
    this.close = close;
    this.answer = answer;
    this.now = now;
    this.log = log;
    this.lastSeq = Number(lastSeq) || 0;
    this.count = 0;
    this.dialogOpen = null; // {tab, type, message, defaultPrompt, token, overlay, at}
    this.selectOpen = null; // {tab, token, options, overlay}
    this.menuOpen = null; // {tab, token, items, overlay}: items with their actions (lib/menu.js)
    this.picking = null; // the file chooser token whose picker is open
    this.pickedToken = null; // the one answered last
    this.bursts = new Map(); // tab -> {times, quietUntil}: its recent dialogs
  }

  // A page's JS dialog: one overlay at a time. The same dialog again (the daemon repeats a pending
  // one each time its page is shown) within REOPEN_MS of its overlay opening keeps that overlay.
  // Later, it opens again: the overlay may have closed without its answer reaching here (Herdr
  // sees no open overlays), and the page would wait forever. Another one replaces it: another
  // tab's open dialog is answered Cancel; the same tab's is gone in the daemon, which keeps one
  // (or, replayed, still pending there). A replaced overlay's late answer has an old token.
  dialog(ev) {
    if (!isSet(ev?.tab)) return;
    const ask = {
      tab: ev.tab,
      type: String(ev.type ?? "alert"),
      message: String(ev.message ?? "").slice(0, MAX_MESSAGE),
      defaultPrompt: String(ev.defaultPrompt ?? "").slice(0, MAX_MESSAGE),
    };
    const open = this.dialogOpen;
    if (open && sameDialog(open, ask) && this.now() - open.at < REOPEN_MS) return;
    // A replay of the open one opens it again below; any other dialog counts toward the burst.
    if (!(open && sameDialog(open, ask)) && this.muted(ask.tab, ask.type)) {
      if (open?.tab === ask.tab) { // gone in the daemon, which has only the new one
        this.dialogOpen = null;
        this.shut(open.overlay);
      }
      this.answer("dialog", { tab: ask.tab, accept: false });
      return;
    }
    if (open) {
      this.dialogOpen = null;
      this.shut(open.overlay);
      if (open.tab !== ask.tab) this.answer("dialog", { tab: open.tab, accept: false });
    }
    const token = `d${this.now()}-${++this.count}`;
    const props = { role: "dialog", ...ask, token };
    const overlay = this.open({ mod: "web", kind: "dialog", modal: true, width: DIALOG_W, height: ask.type === "prompt" ? PROMPT_H : DIALOG_H, props });
    this.dialogOpen = { ...ask, token, overlay, at: this.now() };
  }

  // A click on a <select>: its list under it. A newer one replaces an open list, which leaves its
  // select unchanged (as Esc does). place: {origin, zoom, area} of the page area. pressedAt: when
  // this panel last sent a press to that tab (null if never). Only a press opens a list: a page
  // script can call the hook's binding by itself, and that one is answered -1 (unchanged).
  select(ev, place, pressedAt = null) {
    if (!isSet(ev?.tab) || !isSet(ev?.token)) return;
    if (!(Number.isFinite(pressedAt) && this.now() - pressedAt <= PRESS_MS)) {
      this.answer("select", { tab: ev.tab, token: ev.token, index: -1 });
      return;
    }
    const options = readOptions(ev.options);
    if (!options.length) return;
    this.shutPopup();
    const selected = clampSelected(ev.selected, options.length);
    const spot = selectPopup({ ...place, rect: ev.rect, count: options.length });
    const props = { role: "select", tab: ev.tab, token: ev.token, options, selected };
    const overlay = this.open({ mod: "web", kind: "popup", ...spot, props });
    this.selectOpen = { tab: ev.tab, token: ev.token, options, overlay };
  }

  // A right-click the page left to the browser: this mod's menu at the press, only right after a
  // right press this panel sent to that tab. press: Panel.lastPress ({at, button, x, y}), null for
  // a tab other than the one on screen. A page script can call the hook's binding by itself: then
  // nothing opens, and nothing needs an answer (the page waits for none). It replaces an open menu
  // or list. place: {origin, zoom, area} of the page area; page: its {canBack, canForward}.
  menu(ev, place, press, page) {
    if (!isSet(ev?.tab) || !isSet(ev?.token)) return;
    if (!(press?.button === "right" && Number.isFinite(press.at) && this.now() - press.at <= PRESS_MS)) return;
    const items = menuItems(ev, page);
    this.shutPopup();
    const spot = menuPopup({ ...place, point: { x: press.x, y: press.y }, items });
    const rows = items.map((i) => (i.separator ? { separator: true } : { label: i.label, disabled: i.disabled }));
    const overlay = this.open({ mod: "web", kind: "popup", ...spot, props: { role: "menu", tab: ev.tab, token: ev.token, items: rows } });
    this.menuOpen = { tab: ev.tab, token: ev.token, items, overlay };
  }

  // A file chooser: pick(options) -> paths or null (Herdr's pickFiles), then the answer; a cancel
  // or a failed picker answers [] (no files). One picker at a time; the chooser being picked, or
  // just answered, again (the daemon repeats a pending one on each show) is not asked twice.
  async files(ev, pick) {
    if (!isSet(ev?.tab) || !isSet(ev?.token)) return;
    if (this.picking || ev.token === this.pickedToken) return;
    this.picking = ev.token;
    let paths = null;
    try {
      paths = await pick({ multiple: Boolean(ev.multiple) });
    } catch (e) {
      this.log("files", e);
    }
    this.picking = null;
    this.pickedToken = ev.token;
    const list = Array.isArray(paths) ? paths.filter((p) => typeof p === "string") : [];
    this.answer("files", { tab: ev.tab, token: ev.token, paths: list });
  }

  // From render and the window timer: shared("web.reply"). A new one answers the dialog or list it
  // names by token, if that one is still open; anything else is spent. A pick of the open menu's
  // row comes back, {tab, action}, for the panel copy to run (it needs that call's cx); else null.
  reply(r) {
    const got = takeReply(r, this.lastSeq);
    if (!got) return null;
    this.lastSeq = got.seq;
    if (got.kind === "dialog") {
      const d = this.dialogOpen;
      if (!d || got.token !== d.token) return null;
      this.dialogOpen = null;
      const args = { tab: d.tab, accept: got.accept === true };
      if (d.type === "prompt" && args.accept && typeof got.text === "string") args.text = got.text;
      this.answer("dialog", args);
    } else if (got.kind === "select") {
      const s = this.selectOpen;
      if (!s || got.token !== s.token) return null;
      const i = got.index;
      if (!Number.isInteger(i) || i < 0 || i >= s.options.length || s.options[i].disabled) return null;
      this.selectOpen = null;
      this.answer("select", { tab: s.tab, token: s.token, index: i });
    } else if (got.kind === "menu") {
      const m = this.menuOpen;
      if (!m || got.token !== m.token || !Number.isInteger(got.index)) return null;
      const item = m.items[got.index];
      if (!item || item.separator || item.disabled) return null;
      this.menuOpen = null;
      return { tab: m.tab, action: item.action };
    }
    return null;
  }

  // --- inside ---

  // Like Chrome's "prevent additional dialogs": the tab's dialog after DIALOG_BURST of them within
  // BURST_MS, and every one for QUIET_MS after it, is muted. Never a beforeunload: only the person's
  // navigation raises one, and muting it (Cancel) would keep them on the page.
  muted(tab, type) {
    if (type === "beforeunload") return false;
    const now = this.now();
    const b = this.bursts.get(tab) ?? { times: [], quietUntil: 0 };
    this.bursts.set(tab, b);
    if (now < b.quietUntil) return true;
    b.times = b.times.filter((t) => now - t < BURST_MS);
    if (b.times.length >= DIALOG_BURST) {
      b.times = [];
      b.quietUntil = now + QUIET_MS;
      return true;
    }
    b.times.push(now);
    return false;
  }

  // The open list or menu goes: one popup at a time. A list closed so leaves its select as it was.
  shutPopup() {
    for (const key of ["selectOpen", "menuOpen"]) {
      const open = this[key];
      if (!open) continue;
      this[key] = null;
      this.shut(open.overlay);
    }
  }

  shut(id) {
    try {
      this.close(id);
    } catch (e) {
      this.log("overlay", e);
    }
  }
}
