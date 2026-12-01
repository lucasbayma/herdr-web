// GPUI key names -> DOM key, code, Windows keyCode, text.
export const NAMED = {
  enter: ["Enter", "Enter", 13, "\r"], backspace: ["Backspace", "Backspace", 8], tab: ["Tab", "Tab", 9],
  escape: ["Escape", "Escape", 27], delete: ["Delete", "Delete", 46], space: [" ", "Space", 32, " "],
  left: ["ArrowLeft", "ArrowLeft", 37], right: ["ArrowRight", "ArrowRight", 39], up: ["ArrowUp", "ArrowUp", 38],
  down: ["ArrowDown", "ArrowDown", 40], home: ["Home", "Home", 36], end: ["End", "End", 35],
  pageup: ["PageUp", "PageUp", 33], pagedown: ["PageDown", "PageDown", 34],
};
export const EDIT_CMDS = { "cmd-a": "selectAll", "cmd-z": "undo", "cmd-shift-z": "redo" };
// Mac line/document navigation: keystroke -> [editing command, NAMED key].
const NAV_CMDS = {
  "cmd-left": ["moveToBeginningOfLine", "left"],
  "cmd-right": ["moveToEndOfLine", "right"],
  "cmd-shift-left": ["moveToBeginningOfLineAndModifySelection", "left"],
  "cmd-shift-right": ["moveToEndOfLineAndModifySelection", "right"],
  "cmd-up": ["moveToBeginningOfDocument", "up"],
  "cmd-down": ["moveToEndOfDocument", "down"],
  "cmd-shift-up": ["moveToBeginningOfDocumentAndModifySelection", "up"],
  "cmd-shift-down": ["moveToEndOfDocumentAndModifySelection", "down"],
  "cmd-backspace": ["deleteToBeginningOfLine", "backspace"],
};
const LOCAL = {
  "cmd-c": "copy", "cmd-v": "paste", "cmd-x": "cut", "cmd-l": "address",
  "cmd-r": "reload", "cmd-[": "back", "cmd-]": "forward",
};

// CDP modifier bitmask: Alt 1, Ctrl 2, Meta 4, Shift 8.
export function mods(m) {
  return (m?.alt ? 1 : 0) | (m?.control ? 2 : 0) | (m?.platform ? 4 : 0) | (m?.shift ? 8 : 0);
}

export function keyCodeFor(ch) {
  if (/^[a-z]$/i.test(ch)) return ch.toUpperCase().charCodeAt(0);
  if (/^[0-9]$/.test(ch)) return ch.charCodeAt(0);
  return 0;
}

export function codeFor(ch) {
  if (/^[a-z]$/i.test(ch)) return `Key${ch.toUpperCase()}`;
  if (/^[0-9]$/.test(ch)) return `Digit${ch}`;
  return "";
}

const pair = (down, up) => ({ send: [down, up] });

// GPUI KeyEvent -> {local} | {send: op[]} | null (null: Herdr keeps the key).
export function translateKey(e, tab) {
  const ks = e?.keystroke;
  const m = e?.modifiers;
  const modifiers = mods(m);
  const op = (type, key, code, keyCode, extra = {}) => ({ tab, type, key, code, keyCode, modifiers, ...extra });
  if (Object.hasOwn(LOCAL, ks)) return { local: LOCAL[ks] };
  if (Object.hasOwn(EDIT_CMDS, ks)) {
    const code = codeFor(e.key);
    const keyCode = keyCodeFor(e.key);
    return pair(op("rawKeyDown", e.key, code, keyCode, { commands: [EDIT_CMDS[ks]] }), op("keyUp", e.key, code, keyCode));
  }
  if (Object.hasOwn(NAV_CMDS, ks)) {
    const [command, name] = NAV_CMDS[ks];
    const [key, code, keyCode] = NAMED[name];
    return pair(op("rawKeyDown", key, code, keyCode, { commands: [command] }), op("keyUp", key, code, keyCode));
  }
  if (m?.platform) return null;
  const named = Object.hasOwn(NAMED, e.key) ? NAMED[e.key] : null;
  if (named) {
    const [key, code, keyCode, text] = named;
    const withText = text && !m?.control;
    return pair(
      op(withText ? "keyDown" : "rawKeyDown", key, code, keyCode, withText ? { text, unmodifiedText: text } : {}),
      op("keyUp", key, code, keyCode),
    );
  }
  const ch = e.key_char;
  if (typeof ch === "string" && ch.length > 0 && !m?.control) {
    const code = codeFor(e.key);
    const keyCode = keyCodeFor(e.key);
    // Option composes a character ("ç"): without the Alt bit Chrome inserts it, not a shortcut.
    const modifiers = mods({ ...m, alt: false });
    return pair(
      { ...op("keyDown", ch, code, keyCode, { text: ch, unmodifiedText: ch }), modifiers },
      { ...op("keyUp", ch, code, keyCode), modifiers },
    );
  }
  if (m?.control && /^[a-z]$/.test(e.key)) {
    const code = codeFor(e.key);
    const keyCode = keyCodeFor(e.key);
    return pair(op("rawKeyDown", e.key, code, keyCode), op("keyUp", e.key, code, keyCode));
  }
  return null;
}

// --- Herdr's own shortcuts ---

const MOD_ALIASES = {
  ctrl: "ctrl", control: "ctrl", alt: "alt", option: "alt", shift: "shift",
  cmd: "cmd", super: "cmd", win: "cmd", platform: "cmd", fn: "fn", function: "fn",
};
const MOD_ORDER = ["ctrl", "alt", "shift", "cmd", "fn"];
// macOS spells a shifted punctuation key either way (US layout): cmd-} is cmd-shift-].
const UNSHIFTED = {
  "~": "`", "!": "1", "@": "2", "#": "3", $: "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
  _: "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", '"': "'", "<": ",", ">": ".", "?": "/",
};

// One spelling per keypress: modifiers in a fixed order, the key lowercased and unshifted. Null
// for a sequence ("ctrl-k ctrl-s") or anything else that is not one chord.
export function canonicalKeystroke(ks) {
  if (typeof ks !== "string" || ks === "" || /\s/.test(ks)) return null;
  const parts = ks.split("-");
  const mods = new Set();
  let i = 0;
  while (i < parts.length - 1 && Object.hasOwn(MOD_ALIASES, parts[i].toLowerCase())) mods.add(MOD_ALIASES[parts[i++].toLowerCase()]);
  let key = parts.slice(i).join("-").toLowerCase();
  if (key === "") return null;
  if (Object.hasOwn(UNSHIFTED, key)) {
    key = UNSHIFTED[key];
    mods.add("shift");
  }
  return [...MOD_ORDER.filter((m) => mods.has(m)), key].join("-");
}

// keys() -> whether Herdr keeps this keystroke while the page holds the keyboard: bound in
// section `mod:<mod>` (the keymap runs it through nextCommand, so it runs once whatever the
// dispatch order), else in `layout:<shown layout>`, else in `global`. A binding to "terminal"
// hands the key to the focused program, here the page.
export function heldByHerdr(keystroke, keys, layoutName, mod = "web") {
  const ks = canonicalKeystroke(keystroke);
  if (!ks || !Array.isArray(keys)) return false;
  const bound = (section) => keys.find((b) => b?.section === section && canonicalKeystroke(b.keys) === ks);
  const m = bound(`mod:${mod}`);
  if (m) return m.action !== "terminal";
  const b = (typeof layoutName === "string" && layoutName ? bound(`layout:${layoutName}`) : null) ?? bound("global");
  return Boolean(b) && b.action !== "terminal";
}
