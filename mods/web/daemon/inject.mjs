// Headless Chrome draws no native <select> list. This script, injected into every document,
// hands a click on a plain dropdown to the daemon through the `__herdrWebSelect` binding; the mod
// shows its own list and the answer comes back through applyOption().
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
