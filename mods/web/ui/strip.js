// Strips over the bottom of the page area, never resizing it (the page's viewport stays) and never
// on top of each other: while a login popup shows in place of the page, its strip with the close
// button; above it, for STRIP_MS after a download, "↓ name · Show in Finder". The bottom is
// where a sign-in page has the least (its buttons sit at the top and centre). A press on a strip
// stays there: it never reaches the page under it. `v` is the view (main.js).
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { POPUP_STRIP, POPUP_CLOSE, SHOW_IN_FINDER, strip } from "./copy.js";

const STRIP_H = 28;
const stop = (_e, cx) => cx.stop_propagation();

function bar(t, id, bottom) {
  return h_flex().id(id).absolute().left(0).bottom(bottom).w_full().h(STRIP_H).px(10).items_center()
    .bg(t.popover).border_t(1).border_color(t.border).text_size(12).text_color(t.foreground)
    .on_mouse_down("left", stop).on_mouse_down("right", stop);
}

// v.download: {name, path}, only for a file inside ~/Downloads. The name is cut short when long;
// "· Show in Finder" follows it, and the rest of the strip is empty.
function downloadStrip(v, t, bottom) {
  return bar(t, "web-download", bottom).gap(4).cursor_pointer().hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => v.reveal(cx))
    .child(div().min_w(0).truncate().child(strip(v.download.name)))
    .child(div().flex_none().text_color(t.accent).child(`· ${SHOW_IN_FINDER}`))
    .child(div().flex_1());
}

function popupStrip(v, t, bottom) {
  return bar(t, "web-popup", bottom).gap(8)
    .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(POPUP_STRIP))
    .child(div().id("web-popup-close").flex_none().h(22).px(10).flex().items_center().rounded(6).border_1()
      .border_color(t.input).bg(t.raised).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click(() => v.closePopup()).child(POPUP_CLOSE));
}

// The strips that show, stacked up from `bottom` px: the popup's at the edge (it stays while the
// popup is open), the download's above it.
export function strips(v, t, { popup, bottom = 0 }) {
  const out = [];
  let at = bottom;
  if (popup) {
    out.push(popupStrip(v, t, at));
    at += STRIP_H;
  }
  if (v.download) out.push(downloadStrip(v, t, at));
  return out;
}
