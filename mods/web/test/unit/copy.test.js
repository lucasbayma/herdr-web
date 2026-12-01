import test from "node:test";
import assert from "node:assert/strict";
import * as c from "../../ui/copy.js";
const TABLE = {
  ADDRESS_PLACEHOLDER: "Address or search",
  EMPTY_HINT: "Type an address, or Cmd+click a link in the terminal.",
  RECENT_TITLE: "Recent addresses",
  FAILED: "The browser didn't open.",
  FAILED_PROFILE: "Couldn't use this profile's logins.",
  RETRY: "Try again",
  RESTART_PROFILE: "Switching profile… pages will reload.",
  RESTART_REFRESH: "Bringing logins from Chrome… pages will reload.",
  RESTART_SCALE: "Adjusting sharpness… pages will reload.",
  RESTART_CRASH: "The browser closed. Reopening…",
  REFRESH_NOTHING: "Nothing new in Chrome yet. It can take up to 30 s to save a login; try again in a moment.",
  PROFILE_TITLE: "Chrome profile",
  REFRESH_ITEM: "Bring logins from Chrome",
  DIALOG_TITLE: "This page says",
  OK: "OK",
  CANCEL: "Cancel",
  LEAVE_TITLE: "Leave this page?",
  LEAVE: "Leave",
  STAY: "Stay",
  POPUP_STRIP: "Login window",
  POPUP_CLOSE: "Close window",
  DOWNLOAD_DONE: "Download complete",
  DOWNLOAD_FAILED: "Download failed",
  SHOW_IN_FINDER: "Show in Finder",
  MENU_OPEN_LINK: "Open link",
  MENU_OPEN_LINK_CHROME: "Open link in Chrome",
  MENU_COPY_LINK: "Copy link address",
  MENU_COPY_IMAGE: "Copy image address",
  MENU_CUT: "Cut",
  MENU_COPY: "Copy",
  MENU_PASTE: "Paste",
  MENU_BACK: "Back",
  MENU_FORWARD: "Forward",
  MENU_RELOAD: "Reload",
};
test("every contract text, exactly", () => {
  assert.equal(Object.keys(TABLE).length, 34);
  for (const [name, text] of Object.entries(TABLE)) assert.equal(c[name], text, name);
});
test("copy", () => {
  assert.equal(c.REFRESH_NOTHING, "Nothing new in Chrome yet. It can take up to 30 s to save a login; try again in a moment.");
  assert.equal(c.RESTART_PROFILE, "Switching profile… pages will reload.");
  assert.equal(c.ADDRESS_PLACEHOLDER, "Address or search");
  assert.equal(c.OK, "OK");
  assert.equal(c.CANCEL, "Cancel");
  assert.equal(c.strip("a.pdf"), "↓ a.pdf");
  assert.equal(Object.keys(c).length, 35);
  for (const v of Object.values(c)) assert.ok(typeof v === "string" || typeof v === "function");
});
