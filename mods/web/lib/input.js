// Page input, apart from Herdr: GPUI pointer, wheel and key events -> the daemon's `mouse`,
// `wheel`, `key`, `text` and `copy` ops, in CSS px. One mouse move and one wheel in flight at a
// time: a newer move replaces the queued one, and wheel deltas add up meanwhile (the study's
// "await" mode). The view (main.js) hands every event here with the tab input goes to
// (Panel.inputTab, null when none) and the zoom. It imports nothing from herdr or gpui.
import { mods, translateKey } from "./keys.js";

const BITS = { left: 1, right: 2, middle: 4 };
const DELETE = { keystroke: "delete", key: "delete", modifiers: {} };

const isPoint = (p) => Number.isFinite(p?.x) && Number.isFinite(p?.y);

// CDP's `buttons` bitmask for one button; 0 for buttons it has no bit for here.
export function buttonBits(button) {
  return Object.hasOwn(BITS, button) ? BITS[button] : 0;
}

// The window px of the top left of the element the event was measured against, or null.
export function windowOrigin(e) {
  const p = e?.position;
  const l = e?.local_position;
  if (!isPoint(p) || !isPoint(l)) return null;
  return { x: p.x - l.x, y: p.y - l.y };
}

// The event's point in the page, CSS px: local_position / zoom, or (position - origin) / zoom
// when the event has no local_position. Outside the area it stays outside (a drag that left it).
export function cssPoint(e, zoom, origin = null) {
  const z = zoom > 0 ? zoom : 1;
  const l = e?.local_position;
  if (isPoint(l)) return { x: l.x / z, y: l.y / z };
  const p = e?.position;
  if (isPoint(p) && isPoint(origin)) return { x: (p.x - origin.x) / z, y: (p.y - origin.y) / z };
  return null;
}

// GPUI's wheel delta (window px) -> how far the page scrolls, CSS px: -delta / zoom.
export function wheelDelta(e, zoom) {
  const z = zoom > 0 ? zoom : 1;
  return { dx: -(Number(e?.delta?.x) || 0) / z || 0, dy: -(Number(e?.delta?.y) || 0) / z || 0 };
}

// send(msg) -> promise. One message in flight; what comes meanwhile waits as one queued message,
// merge(queued, next) of them (by default the newest). An answer or a failure sends the queued one.
export function oneInFlight(send, merge = (_queued, next) => next) {
  let busy = false;
  let queued = null;
  const run = (msg) => {
    busy = true;
    let p;
    try {
      p = Promise.resolve(send(msg));
    } catch {
      p = Promise.resolve();
    }
    p.then(done, done);
  };
  const done = () => {
    const next = queued;
    queued = null;
    if (next) run(next);
    else busy = false;
  };
  return {
    push(msg) {
      if (!busy) run(msg);
      else queued = queued ? merge(queued, msg) : msg;
    },
    clear() {
      queued = null;
    },
    get busy() {
      return busy;
    },
  };
}

// Two wheels of one tab add up at the latest point; another tab's starts over.
export function mergeWheel(queued, next) {
  if (queued.tab !== next.tab) return next;
  return { ...next, dx: queued.dx + next.dx, dy: queued.dy + next.dy };
}

// web.keylog's footer line.
export function keylogLine(k) {
  const show = (v) => (v === undefined || v === null || v === "" ? "—" : v);
  const ch = k?.key_char === undefined || k?.key_char === null ? "—" : JSON.stringify(k.key_char);
  return `keystroke ${show(k?.keystroke)} · key ${show(k?.key)} · key_char ${ch}`;
}

export class PageInput {
  // send(op, args): fire and forget. request(op, args) -> promise of the reply (null when dropped).
  // log(where, error): a refusal that is not a lost connection.
  constructor({ send, request, log = () => {} }) {
    this.send = send;
    this.request = request;
    this.log = log;
    this.tab = null;
    this.held = new Set(); // buttons pressed in the area and not released yet
    this.point = null; // the last CSS point sent from
    this.origin = null; // the area's top left, window px, from the latest pointer event (Task 13's popups)
    this.moves = oneInFlight((op) => request("mouse", op));
    this.wheels = oneInFlight((op) => request("wheel", op), mergeWheel);
  }

  // A press over the area (left or right). True when it went to the page: the view then gives the
  // page the keyboard and stops the press there.
  press(tab, button, e, zoom) {
    if (!this.at(tab, e)) return false;
    const pt = cssPoint(e, zoom, this.origin);
    if (!pt) return false;
    this.held.add(button);
    this.button(tab, "mousePressed", button, pt, e);
    return true;
  }

  // A release over the area, or a left release anywhere in the window (both see one over the
  // area): sent once, and only for a press made here.
  release(tab, button, e, zoom) {
    if (!this.at(tab, e) || !this.held.has(button)) return false;
    this.held.delete(button);
    const pt = cssPoint(e, zoom, this.origin) ?? this.point ?? { x: 0, y: 0 };
    this.button(tab, "mouseReleased", button, pt, e);
    return true;
  }

  // A move over the area. While a left press made here is held, the window's moves carry it.
  move(tab, e, zoom) {
    if (!this.at(tab, e) || this.held.has("left")) return;
    this.queueMove(tab, e, zoom);
  }

  // Any move in the window: follows a left drag that started in the area, out of it too. A move
  // that reports no left (or right) button held here means it was released outside the window:
  // release it now.
  windowMove(tab, e, zoom) {
    if (!this.at(tab, e)) return;
    const b = e?.pressed_button;
    if (this.held.has("right") && b !== "right") this.release(tab, "right", e, zoom);
    if (!this.held.has("left")) return;
    if (b !== "left") this.release(tab, "left", e, zoom);
    else this.queueMove(tab, e, zoom);
  }

  // A wheel over the area: {dx, dy} sent (CSS px), or null when nothing was.
  wheel(tab, e, zoom) {
    if (!this.at(tab, e)) return null;
    const pt = cssPoint(e, zoom, this.origin);
    const { dx, dy } = wheelDelta(e, zoom);
    if (!pt || (!dx && !dy)) return null;
    this.wheels.push({ tab, x: pt.x, y: pt.y, dx, dy, modifiers: mods(e?.modifiers) });
    return { dx, dy };
  }

  // A key while the page holds the keyboard: {sent: true}, {local} for the view, or null when
  // the key is Herdr's.
  key(tab, e) {
    if (!this.at(tab, null)) return null;
    const r = translateKey(e, tab);
    if (!r) return null;
    if (r.local) return { local: r.local };
    for (const op of r.send) this.send("key", op);
    return { sent: true };
  }

  // The page's selection, "" when none; cut then deletes it with Delete.
  async copy(tab, { cut = false } = {}) {
    let text = "";
    try {
      const r = await this.request("copy", { tab });
      if (typeof r?.text === "string") text = r.text;
    } catch (e) {
      if (!e?.dropped) this.log("copy", e);
    }
    if (cut && text) for (const op of translateKey(DELETE, tab).send) this.send("key", op);
    return text;
  }

  // The clipboard's text into the page. False when there was none.
  paste(tab, text) {
    if (!tab || typeof text !== "string" || text === "") return false;
    this.send("text", { tab, text });
    return true;
  }

  // --- inside ---

  // Every event: where the area is, and whose page it is. Another tab, or none, drops the held
  // buttons and the queued move and wheel.
  at(tab, e) {
    const o = windowOrigin(e);
    if (o) this.origin = o;
    if (tab !== this.tab) {
      this.tab = tab;
      this.held.clear();
      this.moves.clear();
      this.wheels.clear();
    }
    return Boolean(tab);
  }

  // A press or release goes after the move in flight; a queued move would come after it, stale.
  button(tab, type, button, pt, e) {
    this.moves.clear();
    this.point = pt;
    let buttons = 0;
    for (const b of this.held) buttons |= buttonBits(b);
    this.send("mouse", { tab, type, x: pt.x, y: pt.y, button, buttons, clickCount: e?.click_count ?? 1, modifiers: mods(e?.modifiers) });
  }

  queueMove(tab, e, zoom) {
    const pt = cssPoint(e, zoom, this.origin);
    if (!pt) return;
    this.point = pt;
    const b = e?.pressed_button;
    const bits = buttonBits(b);
    this.moves.push({ tab, type: "mouseMoved", x: pt.x, y: pt.y, button: bits ? b : "none", buttons: bits, clickCount: 0, modifiers: mods(e?.modifiers) });
  }
}
