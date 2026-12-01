import test from "node:test";
import assert from "node:assert/strict";
import { MAX_URL, menuItems } from "../../lib/menu.js";
import {
  MENU_OPEN_LINK, MENU_OPEN_LINK_CHROME, MENU_COPY_LINK, MENU_COPY_IMAGE, MENU_CUT, MENU_COPY, MENU_PASTE,
  MENU_BACK, MENU_FORWARD, MENU_RELOAD,
} from "../../ui/copy.js";

const NAV = [MENU_BACK, MENU_FORWARD, MENU_RELOAD];
const LINK = [MENU_OPEN_LINK, MENU_OPEN_LINK_CHROME, MENU_COPY_LINK];
const HISTORY = { canBack: true, canForward: true };
const labels = (items) => items.map((i) => (i.separator ? "—" : i.label));
const items = (ev, page = HISTORY) => menuItems({ link: null, image: null, selection: null, editable: false, ...ev }, page);

test("menuItems: nothing under the pointer is Back, Forward and Reload, with no separator", () => {
  assert.deepEqual(labels(items({})), NAV);
  assert.deepEqual(labels(menuItems(null, null)), NAV);
});

test("menuItems: each thing under the pointer adds its rows, in order, then a separator", () => {
  const link = "https://a.test/x";
  const image = "https://i.test/p.png";
  assert.deepEqual(labels(items({ link })), [...LINK, "—", ...NAV]);
  assert.deepEqual(labels(items({ image })), [MENU_COPY_IMAGE, "—", ...NAV]);
  assert.deepEqual(labels(items({ link, image })), [...LINK, MENU_COPY_IMAGE, "—", ...NAV]);
  assert.deepEqual(labels(items({ selection: "s" })), [MENU_COPY, "—", ...NAV]);
  assert.deepEqual(labels(items({ editable: true })), [MENU_PASTE, "—", ...NAV]);
  assert.deepEqual(labels(items({ editable: true, selection: "s" })), [MENU_CUT, MENU_COPY, MENU_PASTE, "—", ...NAV]);
  assert.deepEqual(labels(items({ link, image, editable: true, selection: "s" })),
    [...LINK, MENU_COPY_IMAGE, MENU_CUT, MENU_COPY, MENU_PASTE, "—", ...NAV]);
  assert.deepEqual(labels(items({ link, selection: "s" })), [...LINK, MENU_COPY, "—", ...NAV]);
});

test("menuItems: Back and Forward are disabled without history that way; Reload never is", () => {
  const disabled = (page) => items({}, page).map((i) => i.disabled);
  assert.deepEqual(disabled({ canBack: true, canForward: true }), [false, false, false]);
  assert.deepEqual(disabled({ canBack: false, canForward: true }), [true, false, false]);
  assert.deepEqual(disabled({ canBack: true, canForward: false }), [false, true, false]);
  assert.deepEqual(disabled({}), [true, true, false]);
  assert.ok(items({ link: "https://a.test/", editable: true, selection: "s" }).filter((i) => !i.separator).slice(0, -3).every((i) => i.disabled === false));
});

test("menuItems: what each row does", () => {
  const link = "https://a.test/x";
  const image = "http://i.test/p.png";
  const actions = items({ link, image, editable: true, selection: "s" }).filter((i) => !i.separator).map((i) => i.action);
  assert.deepEqual(actions, [
    { kind: "nav", url: link },
    { kind: "chrome", url: link },
    { kind: "write", text: link },
    { kind: "write", text: image },
    { kind: "local", local: "cut" },
    { kind: "local", local: "copy" },
    { kind: "local", local: "paste" },
    { kind: "act", act: "back" },
    { kind: "act", act: "forward" },
    { kind: "act", act: "reload" },
  ]);
});

test("menuItems: only http(s) addresses within the daemon's cap; anything else is not there", () => {
  assert.equal(MAX_URL, 4096);
  for (const bad of ["javascript:alert(1)", "file:///etc/hosts", "data:x", "", 5, {}, `https://a.test/${"x".repeat(MAX_URL)}`]) {
    assert.deepEqual(labels(items({ link: bad, image: bad })), NAV, String(bad).slice(0, 30));
  }
  assert.deepEqual(labels(items({ selection: "", editable: "yes" })), NAV);
});
