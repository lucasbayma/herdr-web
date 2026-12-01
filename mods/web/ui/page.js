// The page area: the daemon's frames stacked over white, the loading bar, and in their place the
// empty state, a restart notice or a failure with Retry; over their bottom the login popup's strip
// and the download strip (ui/strip.js). `v` is the view (main.js). Its size is the page's
// viewport. Its mouse, wheel and keys go to the view's handlers (lib/input.js decides).
import { div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { FAILED, FAILED_PROFILE, RETRY } from "./copy.js";
import { keylogLine } from "../lib/input.js";
import { restartMessage } from "../lib/extras.js";
import { empty } from "./empty.js";
import { strips } from "./strip.js";

// A 2 px accent segment sliding across, natively (no timer). `width`: the area, in written px.
function loadingBar(t, width) {
  if (!(width > 0)) return div();
  const seg = Math.max(24, Math.round(width * 0.3));
  return div().absolute().top(0).left(0).w(seg).h(2).bg(t.accent)
    .loop("left", { from: 0, to: Math.max(0, width - seg), period: 1400 });
}

function notice(t, text) {
  return h_flex().absolute().top(10).left(0).w_full().justify_center()
    .child(div().px(10).py(4).rounded(6).bg(t.popover).border_1().border_color(t.border).shadow_md()
      .text_size(12).text_color(t.foreground).child(text));
}

const KEYLOG_H = 20;

// web.keylog: one line over the bottom of the page, never resizing it.
function keylog(t, k) {
  return div().absolute().bottom(0).left(0).w_full().h(KEYLOG_H).px(8).flex().items_center()
    .bg(t.popover).border_t(1).border_color(t.border).text_size(11).text_color(t.muted)
    .child(div().flex_1().min_w(0).truncate().child(keylogLine(k)));
}

function failure(v, t, code) {
  return v_flex().id("web-failed").absolute().inset_0().bg(t.background).p(16).gap(12).items_start()
    .child(div().whitespace_normal().text_size(13).text_color(t.foreground).child(code === "profile" ? FAILED_PROFILE : FAILED))
    .child(div().id("web-retry").h(28).px(12).flex().items_center().rounded(6).bg(t.solid).text_color(t.solid_foreground)
      .text_size(12).cursor_pointer().hover((s) => s.opacity(0.88)).on_click(() => v.act("retry")).child(RETRY));
}

export function page(v, t) {
  const p = v.panel;
  const failed = Boolean(p.failure);
  const restart = failed ? null : restartMessage(p.restarting);
  // Each layer at its frame's CSS size (= written px), newest on top, shifted by the optimistic
  // scroll (the view feeds it the wheel).
  return div().id("web-page").relative().flex_1().min_h(0).w_full().overflow_hidden().bg("#ffffff")
    .track_focus(v.handle)
    .on_size_change((size) => v.resized(size))
    .on_key_down((e, cx) => v.keyDown(e, cx))
    .on_mouse_down("left", (e, cx) => v.press("left", e, cx))
    .on_mouse_down("right", (e, cx) => v.press("right", e, cx))
    .on_mouse_up("left", (e) => v.release("left", e))
    .on_mouse_up("right", (e) => v.release("right", e))
    .on_window_mouse_up("left", (e) => v.release("left", e)) // a drag selection let go outside the area
    .on_window_mouse_up("right", (e) => v.release("right", e))
    .on_mouse_move((e) => v.move(e))
    .on_window_mouse_move((e) => v.windowMove(e))
    .on_scroll_wheel((e, cx) => v.wheel(e, cx))
    .children(p.layers.map((l) => image(l.path).absolute().top(p.scroll.offset(l.sy)).left(0).w(l.w).h(l.h)))
    .when(!failed && p.page.loading, (el) => el.child(loadingBar(t, p.wanted.vp?.width)))
    .when(!failed && p.empty, (el) => el.child(empty(v, t)))
    .when(Boolean(restart), (el) => el.child(notice(t, restart)))
    .when(failed, (el) => el.child(failure(v, t, p.failure?.code)))
    .when(v.keylog, (el) => el.child(keylog(t, v.lastKey)))
    .children(strips(v, t, { popup: !failed && !p.empty && p.page.popup, bottom: v.keylog ? KEYLOG_H : 0 }));
}
