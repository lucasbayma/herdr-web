// The overlay copies of this mod (props().role): a page's JS dialog, a <select>'s list, the
// right-click menu. They never talk to the daemon and start no loops: they read props() and answer
// through shared state (web.reply), which the panel copy takes (lib/reply.js, lib/panel.js).
// main.js builds one for its role and hands it render and close.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { props, closeOverlay, shared, setShared, theme, checking } from "herdr";
import { ROW, SEPARATOR_H, MAX_OPTIONS, newReply, clampSelected, nextEnabled, dialogChoices } from "../lib/reply.js";

const REPLY = "web.reply";

const p = () => props() ?? {};

function shut() {
  const id = p().overlay;
  if (id) closeOverlay(id);
}

function write(key, value) {
  if (!checking()) setShared(key, value);
}

function reply(kind, fields) {
  write(REPLY, newReply(kind, fields, Date.now(), shared(REPLY)));
}

function dialogButton(t, id, label, primary, onClick) {
  return h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1()
    .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).cursor_pointer().hover((s) => s.opacity(0.88))
    .on_click(onClick).child(label);
}

// A page's alert, confirm, prompt or beforeunload. A button or Enter answers; Esc, or closing it
// any other way, answers Cancel.
export class DialogView {
  constructor(cx) {
    this.answered = false;
    this.handle = cx.focus_handle();
    this.input = null;
    if (p().type === "prompt") {
      const value = typeof p().defaultPrompt === "string" ? p().defaultPrompt : "";
      this.input = InputState.new({ value });
      if (value) this.input.set_selected_range({ start: 0, end: value.length });
      this.input.on("submit", () => this.answer(true));
      this.input.focus();
      if (!checking()) cx.timer.after(600, () => { if (!this.answered) this.input.focus(); }); // as Herdr's prompt
    } else {
      this.handle.focus();
    }
  }

  answer(accept) {
    if (this.answered) return;
    this.write(accept);
    shut();
  }

  write(accept) {
    this.answered = true;
    const { tab, token } = p();
    const fields = { tab, token, accept };
    if (accept && this.input) fields.text = this.input.value();
    reply("dialog", fields);
  }

  // Esc answers Cancel here, so the answer does not hang on close() running.
  key(e, cx) {
    if (e.key === "enter") this.answer(true);
    else if (e.key === "escape") this.answer(false);
    else return;
    cx.stop_propagation();
  }

  // Closed without a button (Herdr's own Esc, or the panel replacing it): Cancel.
  close() {
    if (!this.answered) this.write(false);
  }

  render() {
    const t = theme();
    const { title, buttons } = dialogChoices(p().type);
    const message = typeof p().message === "string" ? p().message : "";
    return v_flex().id("web-dialog").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(18).gap(12).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(div().flex_none().text_size(15).font_semibold().child(title))
      .child(div().id("web-dialog-message").flex_1().min_h(0).overflow_y_scrollbar().whitespace_normal().text_color(t.muted).child(message))
      .when(Boolean(this.input), (el) => el.child(Input.new(this.input).flex_none().h(32).px(10).rounded(8).border_1()
        .border_color(t.accent).bg(t.background).text_size(12.5).text_color(t.foreground)))
      .child(h_flex().flex_none().justify_end().gap(8).text_size(12.5)
        .children(buttons.map((b, i) => dialogButton(t, `web-dialog-${i}`, b.label, i === buttons.length - 1, () => this.answer(b.accept)))));
  }
}

// A <select>'s options under it: disabled ones dimmed and unclickable, the selected one checked.
// A click (or ↑/↓ and Enter) picks; Esc leaves the select as it was.
export class SelectView {
  constructor(cx) {
    this.options = (Array.isArray(p().options) ? p().options : []).slice(0, MAX_OPTIONS);
    this.selected = clampSelected(p().selected, this.options.length);
    this.at = this.selected >= 0 ? this.selected : nextEnabled(this.options, -1, 1);
    this.done = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.scroll = ScrollHandle.new();
    if (this.at >= 0) this.scroll.scroll_to_item(this.at);
  }

  pick(i) {
    const o = this.options[i];
    if (this.done || !o || o.disabled) return;
    this.done = true;
    // Picking the option already selected changes nothing, as in Chrome (no change event).
    if (i !== this.selected) reply("select", { tab: p().tab, token: p().token, index: i });
    shut();
  }

  key(e, cx) {
    if (e.key === "down" || e.key === "up") {
      const next = nextEnabled(this.options, this.at, e.key === "down" ? 1 : -1);
      if (next >= 0) {
        this.at = next;
        this.scroll.scroll_to_item(next);
      }
    } else if (e.key === "enter") {
      this.pick(this.at);
    } else if (e.key === "escape") {
      shut();
    } else {
      return;
    }
    cx.stop_propagation();
    cx.notify();
  }

  close() {}

  render() {
    const t = theme();
    return v_flex().id("web-select").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(4).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .overflow_y_scrollbar().track_scroll(this.scroll)
      .children(this.options.map((o, i) => h_flex().id(`web-option-${i}`).flex_none().h(ROW).px(6).gap(6).items_center().rounded(5)
        .when(i === this.at, (el) => el.bg(t.selected))
        .when(Boolean(o.disabled), (el) => el.text_color(t.dim).opacity(0.5))
        .when(!o.disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.pick(i)))
        .child(div().flex_none().w(14).text_size(11).text_color(t.accent).child(i === this.selected ? "✓" : ""))
        .child(div().flex_1().min_w(0).truncate().child(String(o.label ?? "")))));
  }
}

// The right-click menu's rows (lib/menu.js) and separators: disabled rows dimmed and unclickable.
// No row has the keyboard until ↑ or ↓, as in a native menu. A click (or Enter) picks; Esc closes.
// The pick is the row's index: the panel copy runs its action.
export class MenuView {
  constructor(cx) {
    this.items = Array.isArray(p().items) ? p().items : [];
    this.stops = this.items.map((i) => ({ disabled: Boolean(i?.separator || i?.disabled) })); // what ↑ and ↓ skip
    this.at = -1;
    this.done = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  pick(i) {
    if (this.done || this.stops[i]?.disabled !== false) return;
    this.done = true;
    reply("menu", { tab: p().tab, token: p().token, index: i });
    shut();
  }

  key(e, cx) {
    if (e.key === "down" || e.key === "up") {
      const step = e.key === "down" ? 1 : -1;
      const from = this.at >= 0 ? this.at : step > 0 ? -1 : this.items.length;
      const next = nextEnabled(this.stops, from, step);
      if (next >= 0) this.at = next;
    } else if (e.key === "enter") {
      this.pick(this.at);
    } else if (e.key === "escape") {
      shut();
    } else {
      return;
    }
    cx.stop_propagation();
    cx.notify();
  }

  close() {}

  render() {
    const t = theme();
    return v_flex().id("web-menu").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).p(4).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .children(this.items.map((item, i) => (item?.separator
        ? div().flex_none().mx(6).my((SEPARATOR_H - 1) / 2).h(1).bg(t.border)
        : h_flex().id(`web-menu-${i}`).flex_none().h(ROW).px(8).items_center().rounded(5)
          .when(i === this.at, (el) => el.bg(t.selected))
          .when(Boolean(item?.disabled), (el) => el.text_color(t.dim).opacity(0.5))
          .when(!item?.disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.pick(i)))
          .child(div().flex_1().min_w(0).truncate().child(String(item?.label ?? ""))))));
  }
}

// The view for an overlay role, or null for one this mod does not have.
export function overlayView(role, cx) {
  if (role === "dialog") return new DialogView(cx);
  if (role === "select") return new SelectView(cx);
  if (role === "menu") return new MenuView(cx);
  return null;
}
