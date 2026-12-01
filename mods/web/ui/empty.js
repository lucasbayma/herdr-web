// A tab with no page yet: the hint and the last addresses, each one click away. `v` is the view.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { EMPTY_HINT, RECENT_TITLE } from "./copy.js";

const shortUrl = (url) => String(url ?? "").replace(/^https?:\/\//i, "");

export function empty(v, t) {
  const recent = v.panel.recent.slice(0, 8);
  return v_flex().id("web-empty").absolute().inset_0().bg(t.background).p(16).gap(16)
    .child(div().whitespace_normal().text_size(13).text_color(t.muted).child(EMPTY_HINT))
    .when(recent.length > 0, (el) => el.child(v_flex().gap(2)
      .child(div().px(8).pb(4).text_size(11).text_color(t.dim).child(RECENT_TITLE))
      .children(recent.map((url, i) => h_flex().id(`web-recent-${i}`).px(8).py(5).rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(() => v.go(url))
        .child(div().flex_1().min_w(0).truncate().text_size(12).child(shortUrl(url)))))));
}
