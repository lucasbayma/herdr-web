// A page's own copy (the daemon's `clip` event: a copy button, execCommand), apart from Herdr.
// Headless Chrome keeps what a page copies to itself; main.js writes the text to the Mac's
// clipboard when clipText says so. A page script can call the hook's binding by itself, so only a
// copy right after the person pressed or typed on that page gets through. Imports nothing from
// herdr or gpui.

export const CLIP_MS = 5000; // Chrome's user activation lasts about 5 s; copy buttons may write after a short fetch
export const MAX_CLIP_BYTES = 1048576; // the daemon's cap, again: 1 MiB of UTF-8, Herdr's own OSC 52 cap

// The UTF-8 length of a string, as an encoder writes it (a lone surrogate becomes U+FFFD, 3 bytes).
export function utf8Bytes(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00 && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

// The text for the clipboard, or null. ev: the `clip` event; inputTab: the page on screen that
// input goes to (Panel.inputTab); activatedAt: when this panel last sent that tab a press or a key
// down (Panel.activatedAt); now: ms.
export function clipText(ev, { inputTab, activatedAt, now }) {
  if (typeof inputTab !== "string" || inputTab === "" || ev?.tab !== inputTab) return null;
  if (!(Number.isFinite(activatedAt) && now - activatedAt <= CLIP_MS)) return null;
  const text = ev.text;
  if (typeof text !== "string" || text === "" || utf8Bytes(text) > MAX_CLIP_BYTES) return null;
  return text;
}
