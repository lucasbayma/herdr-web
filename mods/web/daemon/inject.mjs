// Scripts injected into every document (main world, at document start), each calling the daemon
// through a binding of its own. The daemon reads what they send with the parse* functions below:
// the page's own words, never trusted.
//
// Headless Chrome draws no native <select> list. SELECT_HOOK hands a click on a plain dropdown to
// the daemon through the `__herdrWebSelect` binding; the mod shows its own list and the answer
// comes back through applyOption().
export const SELECT_BINDING = "__herdrWebSelect";

export const SELECT_HOOK = `(() => {
  if (window.__herdrWebHooked) return;
  window.__herdrWebHooked = true;
  document.addEventListener("mousedown", (e) => {
    if (!e.isTrusted || e.button !== 0) return;
    const s = e.target && e.target.closest ? e.target.closest("select") : null;
    if (!s || s.disabled || s.multiple || s.size > 1) return;
    if (typeof window.${SELECT_BINDING} !== "function") return;
    e.preventDefault();
    s.focus();
    window.__herdrWebSel = s;
    const r = s.getBoundingClientRect();
    window.${SELECT_BINDING}(JSON.stringify({
      options: Array.from(s.options, (o) => ({
        label: o.label,
        disabled: o.disabled || (!!o.parentElement && o.parentElement.tagName === "OPTGROUP" && o.parentElement.disabled),
      })),
      selected: s.selectedIndex,
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
    }));
  }, true);
})();`;

// The expression that applies option `index` to the select the hook last captured.
export function applyOption(index) {
  const i = Math.trunc(Number(index));
  if (!Number.isInteger(i) || i < 0) throw new RangeError("bad option index");
  return `(() => {
    const s = window.__herdrWebSel;
    if (!s || !s.isConnected || ${i} >= s.options.length) return false;
    s.selectedIndex = ${i};
    s.dispatchEvent(new Event("input", { bubbles: true }));
    s.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  })()`;
}

// What a page's own copy wrote. Headless Chrome keeps it in a clipboard of its own, never the
// Mac's: CLIP_HOOK hands the text to the daemon through `__herdrWebClip`, and the mod writes it to
// the Mac's clipboard right after the person acted on that page. It reports
// navigator.clipboard.writeText's text and write()'s first text/plain item once Chrome took them,
// and a trusted copy or cut event: the page's own data when it prevented the default (it set the
// clipboard itself), else the selection, as Chrome copies. The listener is on window, added before
// any of the page's: the page's element and document listeners have run when it runs, and its
// window listeners only after, so the event's outcome is read once dispatch is over. Script-made
// events are ignored.
export const CLIP_BINDING = "__herdrWebClip";
export const MAX_CLIP_BYTES = 1048576; // 1 MiB of UTF-8: Herdr's own OSC 52 cap

// The selected text: in the focused input or textarea, else the document's.
const SELECTED = `const selected = () => {
    const a = document.activeElement;
    if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA") && typeof a.selectionStart === "number") return a.value.slice(a.selectionStart, a.selectionEnd);
    const s = getSelection();
    return s ? String(s) : "";
  };`;

export const CLIP_HOOK = `(() => {
  if (window.__herdrWebClipHooked) return;
  window.__herdrWebClipHooked = true;
  const bound = window.${CLIP_BINDING};
  const stringify = JSON.stringify;
  const later = setTimeout;
  const report = (text) => {
    const call = typeof bound === "function" ? bound : window.${CLIP_BINDING};
    if (typeof text === "string" && text !== "" && typeof call === "function") call(stringify({ text }));
  };
  ${SELECTED}
  const C = window.Clipboard && window.Clipboard.prototype;
  if (C && typeof C.writeText === "function") {
    const writeText = C.writeText;
    C.writeText = function (text) {
      const p = writeText.apply(this, arguments);
      if (p && typeof p.then === "function") p.then(() => { try { report(typeof text === "string" ? text : String(text)); } catch {} }, () => {});
      return p;
    };
  }
  if (C && typeof C.write === "function") {
    const write = C.write;
    const plain = async (items) => {
      for (const item of Array.from(items || [])) {
        if (item && item.types && Array.from(item.types).includes("text/plain")) return (await item.getType("text/plain")).text();
      }
      return "";
    };
    C.write = function (items) {
      const p = write.apply(this, arguments);
      if (p && typeof p.then === "function") p.then(() => plain(items).then(report), () => {}).catch(() => {});
      return p;
    };
  }
  const onCopy = (e) => {
    if (!e.isTrusted) return;
    const prevented = e.defaultPrevented;
    let text = "";
    try {
      text = prevented ? (e.clipboardData ? e.clipboardData.getData("text/plain") : "") : selected();
    } catch {}
    // A window listener of the page's that prevents it after this one set data this one can't
    // read (Chrome locks the data once dispatch is over): then nothing.
    later(() => { if (e.defaultPrevented === prevented) report(text); }, 0);
  };
  addEventListener("copy", onCopy);
  addEventListener("cut", onCopy);
})();`;

// The longest payload a text within the cap can make: JSON writes one UTF-16 unit in at most 6 chars.
const MAX_CLIP_PAYLOAD = 6 * MAX_CLIP_BYTES + 16;

/** A clip payload -> {text}, or null: not JSON, no text, an empty one, or over MAX_CLIP_BYTES. */
export function parseClip(payload) {
  if (typeof payload !== "string" || payload.length > MAX_CLIP_PAYLOAD) return null;
  let p;
  try { p = JSON.parse(payload); } catch { return null; }
  const text = p && typeof p === "object" ? p.text : undefined;
  if (typeof text !== "string" || text === "" || Buffer.byteLength(text, "utf8") > MAX_CLIP_BYTES) return null;
  return { text };
}

// Headless Chrome has no context menu: MENU_HOOK hands a trusted right-click the page leaves to
// the browser (it did not prevent it) to the daemon through `__herdrWebMenu`, with what was under
// the pointer, and the mod shows its own menu. Like the clip hook's, its listener is on window and
// reads the outcome once dispatch is over: a page that shows its own menu prevents the event.
// Where the menu goes is the mod's (the press it sent): coordinates here are wrong inside iframes.
export const MENU_BINDING = "__herdrWebMenu";
export const MAX_MENU_URL = 4096;
export const MAX_MENU_TEXT = 4096; // the selection is cut short: the menu only asks whether there is one

// Inputs that take no typed text: no Cut or Paste on them.
const NOT_TEXT = ["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"];

export const MENU_HOOK = `(() => {
  if (window.__herdrWebMenuHooked) return;
  window.__herdrWebMenuHooked = true;
  const bound = window.${MENU_BINDING};
  const stringify = JSON.stringify;
  const later = setTimeout;
  ${SELECTED}
  const web = (u) => (typeof u === "string" && /^https?:/i.test(u) && u.length <= ${MAX_MENU_URL} ? u : null);
  const notText = ${JSON.stringify(NOT_TEXT)};
  const editable = (el) => {
    if (!el) return false;
    const field = el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !notText.includes(String(el.type).toLowerCase()));
    return field ? !el.disabled && !el.readOnly : el.isContentEditable === true;
  };
  addEventListener("contextmenu", (e) => {
    if (!e.isTrusted || e.defaultPrevented) return;
    // The real target and its ancestors, through open shadow roots too.
    const path = typeof e.composedPath === "function" ? e.composedPath() : [];
    const el = path.find((n) => n && n.nodeType === 1) || null;
    const a = path.find((n) => n && n.nodeType === 1 && n.matches("a[href]") && typeof n.href === "string");
    const img = el && el.tagName === "IMG" ? el : null;
    const info = {
      link: a ? web(a.href) : null,
      image: img ? web(img.currentSrc || img.src) : null,
      selection: selected().slice(0, ${MAX_MENU_TEXT}) || null,
      editable: editable(el),
    };
    later(() => {
      const call = typeof bound === "function" ? bound : window.${MENU_BINDING};
      if (!e.defaultPrevented && typeof call === "function") call(stringify(info));
    }, 0);
  });
})();`;

// The longest payload the hook can make: two addresses as Chrome writes them (ASCII that JSON
// leaves as is) and a selection, which JSON writes in at most 6 chars a UTF-16 unit.
const MAX_MENU_PAYLOAD = 2 * MAX_MENU_URL + 6 * MAX_MENU_TEXT + 256;

// An http(s) address of at most MAX_MENU_URL chars, as Chrome writes it, or null.
function menuUrl(v) {
  if (typeof v !== "string" || v.length > MAX_MENU_URL) return null;
  let u;
  try { u = new URL(v); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  return u.href.length <= MAX_MENU_URL ? u.href : null;
}

/** A menu payload -> {link, image, selection, editable} with their types enforced, or null. */
export function parseMenu(payload) {
  if (typeof payload !== "string" || payload.length > MAX_MENU_PAYLOAD) return null;
  let p;
  try { p = JSON.parse(payload); } catch { return null; }
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const selection = typeof p.selection === "string" && p.selection !== "" ? p.selection.slice(0, MAX_MENU_TEXT) : null;
  return { link: menuUrl(p.link), image: menuUrl(p.image), selection, editable: p.editable === true };
}
