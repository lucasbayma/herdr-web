// The right-click menu's rows, apart from Herdr. Headless Chrome has no context menu: the daemon
// says what was under the pointer (its `menu` event), lib/reply.js opens the rows as a popup of
// this mod (ui/overlays.js), and main.js runs the picked row's action. Imports nothing from herdr
// or gpui.
import {
  MENU_OPEN_LINK, MENU_OPEN_LINK_CHROME, MENU_COPY_LINK, MENU_COPY_IMAGE, MENU_CUT, MENU_COPY, MENU_PASTE,
  MENU_BACK, MENU_FORWARD, MENU_RELOAD,
} from "../ui/copy.js";

export const MAX_URL = 4096; // the daemon's cap, again: the page wrote these

const web = (u) => (typeof u === "string" && u.length <= MAX_URL && /^https?:\/\//i.test(u) ? u : null);

// The menu's entries, in order: rows {label, disabled, action} and {separator: true}. ev: the
// `menu` event ({link, image, selection, editable}); page: the page's {canBack, canForward}. Each
// row only when it applies; Back, Forward and Reload always, after a separator when anything came
// before. An action is what main.js does with a pick:
//   {kind: "nav", url}: this Web tab goes there; {kind: "chrome", url}: the person's own Chrome;
//   {kind: "write", text}: the clipboard; {kind: "local", local: "cut" | "copy" | "paste"}: as the
//   keys do; {kind: "act", act: "back" | "forward" | "reload"}.
export function menuItems(ev, page) {
  const link = web(ev?.link);
  const image = web(ev?.image);
  const selection = typeof ev?.selection === "string" && ev.selection !== "";
  const editable = ev?.editable === true;
  const items = [];
  const row = (label, action, disabled = false) => items.push({ label, disabled, action });
  if (link) {
    row(MENU_OPEN_LINK, { kind: "nav", url: link });
    row(MENU_OPEN_LINK_CHROME, { kind: "chrome", url: link });
    row(MENU_COPY_LINK, { kind: "write", text: link });
  }
  if (image) row(MENU_COPY_IMAGE, { kind: "write", text: image });
  if (editable && selection) row(MENU_CUT, { kind: "local", local: "cut" });
  if (selection) row(MENU_COPY, { kind: "local", local: "copy" });
  if (editable) row(MENU_PASTE, { kind: "local", local: "paste" });
  if (items.length) items.push({ separator: true });
  row(MENU_BACK, { kind: "act", act: "back" }, !page?.canBack);
  row(MENU_FORWARD, { kind: "act", act: "forward" }, !page?.canForward);
  row(MENU_RELOAD, { kind: "act", act: "reload" });
  return items;
}
