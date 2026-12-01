// The browser bar: ← → ↻, the address input, ⤢ (widen the panel or narrow it back), ⤴ (open the
// page in Chrome) and the profile button, the trigger of the profile menu (a Popover). `v` is
// the view (main.js); `v.panel` its state.
import { div } from "gpui-kit";
import { h_flex, v_flex, Input, Popover } from "gpui-base";
import { profileName } from "../lib/profile.js";
import { PROFILE_TITLE, REFRESH_ITEM } from "./copy.js";

export const BAR_HEIGHT = 36;

function button(t, id, label, enabled, onClick) {
  return div().id(id).flex_none().w(26).h(24).flex().items_center().justify_center().rounded(6).text_size(14)
    .text_color(enabled ? t.muted : t.dim)
    .when(!enabled, (el) => el.opacity(0.4))
    .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick))
    .child(label);
}

export const PROFILE_MENU_W = 240;
const MENU_ROW = 30;
const MENU_ROWS_SHOWN = 12;
const MENU_LABEL_MAX = 110; // a label beside a second key leaves the key room to show

// A row: its label, then (for profiles that share a name) the second key in a dimmer, smaller
// type, cut short before the label is.
function menuItem(t, id, label, mark, onClick, detail = null) {
  return h_flex().id(id).flex_none().h(MENU_ROW).px(8).gap(8).items_center().rounded(7).cursor_pointer()
    .hover((s) => s.bg(t.hover)).on_click(onClick)
    .child(detail === null
      ? div().flex_1().min_w(0).truncate().child(label)
      : h_flex().flex_1().min_w(0).gap(6).items_center()
        .child(div().flex_none().max_w(MENU_LABEL_MAX).truncate().child(label))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(detail)))
    .child(div().flex_none().w(12).text_size(11).text_color(t.accent).child(mark));
}

// The menu: the title, one row per profile (the current one checked, at most 12 showing, the rest
// scrolling; profiles that share a name with a second key), a divider and "Trazer logins do Chrome".
function profileMenuContent(v, t, menu) {
  return v_flex().mt(4).w(PROFILE_MENU_W).p(5).rounded(10).border_1().border_color(t.border).bg(t.popover)
    .shadow_md().text_color(t.foreground).text_size(12.5)
    .child(div().flex_none().h(24).px(8).flex().items_center().text_size(11).text_color(t.dim).child(PROFILE_TITLE))
    .child(v_flex().id("web-profile-list").max_h(MENU_ROW * MENU_ROWS_SHOWN).overflow_y_scrollbar()
      .children(menu.items.map((p, i) => menuItem(t, `web-profile-${i}`, p.name, p.current ? "✓" : "", (_e, cx) => v.pickProfile(p.dir, cx), p.detail))))
    .child(div().flex_none().mx(7).my(4).h(1).bg(t.border))
    .child(menuItem(t, "web-refresh", REFRESH_ITEM, "", (_e, cx) => v.refreshLogins(cx)));
}

// `${profileName} ▾`, the name cut short before the ▾ is. A press on it opens the menu under it,
// right edges aligned, so the menu stays inside the panel.
function profileButton(v, t, menu) {
  const p = v.panel;
  const trigger = h_flex().id("web-profile").flex_none().max_w(104).h(24).px(7).gap(4).items_center().rounded(6).border_1()
    .border_color(t.border).bg(t.raised).text_size(12).text_color(t.muted).cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .child(div().min_w(0).truncate().child(String(profileName(p.profiles, v.profile) ?? "")))
    .child(div().flex_none().text_size(10).child("▾"));
  return Popover.new("web-profiles").open(v.profilesOpen).anchor("top_right")
    .on_open_change((open, cx) => v.setProfilesOpen(open, cx))
    .trigger(trigger).content(profileMenuContent(v, t, menu));
}

export function bar(v, t) {
  const p = v.panel;
  const page = Boolean(p.tab && p.address);
  const menu = v.profileMenu;
  return h_flex().id("web-bar").h(BAR_HEIGHT).flex_none().px(6).gap(2).items_center().border_b(1).border_color(t.border)
    .child(button(t, "web-back", "←", page && p.page.canBack, () => v.act("back")))
    .child(button(t, "web-forward", "→", page && p.page.canForward, () => v.act("forward")))
    .child(button(t, "web-reload", "↻", page, () => v.act("reload")))
    .child(div().flex_1().min_w(0).h(26).px(4).child(Input.new(v.input).h(26).text_size(12)))
    .child(button(t, "web-widen", "⤢", v.canWiden, () => v.widen()))
    .child(button(t, "web-chrome", "⤴", Boolean(v.chromeUrl), (_e, cx) => v.openInChrome(cx)))
    .when(menu !== null, (el) => el.child(div().w(4)).child(profileButton(v, t, menu)));
}
