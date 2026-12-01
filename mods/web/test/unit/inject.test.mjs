import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {
  MAX_CLIP_BYTES, MAX_MENU_URL, MAX_MENU_TEXT, SELECT_HOOK, CLIP_HOOK, MENU_HOOK, CLIP_BINDING, MENU_BINDING,
  parseClip, parseMenu,
} from "../../daemon/inject.mjs";

const clip = (v) => JSON.stringify(v);

test("parseClip: the text a page wrote, as is", () => {
  assert.deepEqual(parseClip(clip({ text: "git@github.com:a/b.git" })), { text: "git@github.com:a/b.git" });
  assert.deepEqual(parseClip(clip({ text: " ação \n" })), { text: " ação \n" });
  assert.deepEqual(parseClip(clip({ text: "x", other: 1 })), { text: "x" });
});

test("parseClip: bad JSON, another shape, an empty or non-string text is null", () => {
  for (const bad of ["not json", "null", "[]", '"x"', "1", clip({}), clip({ text: "" }), clip({ text: 5 }), clip({ text: ["a"] }), clip({ text: null })]) {
    assert.equal(parseClip(bad), null, bad);
  }
  assert.equal(parseClip(undefined), null);
  assert.equal(parseClip(42), null);
});

test("parseClip: at most 1 MiB of UTF-8 (Herdr's own OSC 52 cap)", () => {
  assert.equal(MAX_CLIP_BYTES, 1048576);
  assert.equal(parseClip(clip({ text: "a".repeat(MAX_CLIP_BYTES) })).text.length, MAX_CLIP_BYTES);
  assert.equal(parseClip(clip({ text: "a".repeat(MAX_CLIP_BYTES + 1) })), null);
  // Counted in UTF-8 bytes, not characters: "é" is 2.
  assert.ok(parseClip(clip({ text: "é".repeat(MAX_CLIP_BYTES / 2) })));
  assert.equal(parseClip(clip({ text: "é".repeat(MAX_CLIP_BYTES / 2 + 1) })), null);
  // A payload far past any text that fits is not even parsed.
  assert.equal(parseClip(" ".repeat(7 * MAX_CLIP_BYTES) + clip({ text: "x" })), null);
});

const menu = (v) => JSON.stringify(v);
const NONE = { link: null, image: null, selection: null, editable: false };

test("parseMenu: what was under the pointer, types enforced", () => {
  assert.deepEqual(parseMenu(menu({ link: "https://a.test/x", image: "http://i.test/p.png", selection: "hi", editable: true })),
    { link: "https://a.test/x", image: "http://i.test/p.png", selection: "hi", editable: true });
  assert.deepEqual(parseMenu(menu({})), NONE);
  assert.deepEqual(parseMenu(menu({ link: 5, image: {}, selection: ["x"], editable: "yes" })), NONE);
  assert.deepEqual(parseMenu(menu({ selection: "" })), NONE);
});

test("parseMenu: bad JSON or another shape is null", () => {
  for (const bad of ["not json", "null", "[]", '"x"', "1"]) assert.equal(parseMenu(bad), null, bad);
  assert.equal(parseMenu(undefined), null);
  assert.equal(parseMenu(" ".repeat(64 * 1024) + menu({})), null); // no menu needs that much
});

test("parseMenu: http(s) addresses only, at most MAX_MENU_URL chars", () => {
  assert.equal(MAX_MENU_URL, 4096);
  for (const url of ["javascript:alert(1)", "file:///etc/hosts", "data:image/png;base64,AAAA", "blob:https://a.test/1", "about:blank", "not a url", "//a.test/x"]) {
    assert.deepEqual(parseMenu(menu({ link: url, image: url })), NONE, url);
  }
  const long = `https://a.test/${"x".repeat(MAX_MENU_URL - 15)}`;
  assert.equal(long.length, MAX_MENU_URL);
  assert.equal(parseMenu(menu({ link: long })).link, long);
  assert.equal(parseMenu(menu({ link: `${long}y`, image: `${long}y` })).link, null);
  assert.equal(parseMenu(menu({ image: `${long}y` })).image, null);
  // The address as Chrome writes it.
  assert.equal(parseMenu(menu({ link: "HTTPS://A.test/a b" })).link, "https://a.test/a%20b");
});

test("parseMenu: the selection is cut to MAX_MENU_TEXT (the menu only asks whether there is one)", () => {
  assert.equal(MAX_MENU_TEXT, 4096);
  assert.equal(parseMenu(menu({ selection: "s".repeat(MAX_MENU_TEXT + 50) })).selection.length, MAX_MENU_TEXT);
});

// --- the hooks themselves, in a sandbox standing in for a page ---

// A page's globals: a Clipboard whose writes resolve (or reject), window listeners, timers and
// the binding, recording what it was called with.
function sandboxPage({ reject = false, selection = "picked" } = {}) {
  const calls = [];
  const listeners = {};
  const timers = [];
  class Clipboard {
    writeText() { this.last = reject ? Promise.reject(new Error("denied")) : Promise.resolve(); return this.last; }
    write() { this.last = reject ? Promise.reject(new Error("denied")) : Promise.resolve(); return this.last; }
  }
  const page = {
    Clipboard,
    JSON,
    Array,
    Promise,
    document: { activeElement: null, addEventListener() {} },
    getSelection: () => ({ toString: () => selection }),
    setTimeout: (fn) => timers.push(fn),
    addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
    [CLIP_BINDING]: (payload) => calls.push(JSON.parse(payload)),
    [MENU_BINDING]: (payload) => calls.push(JSON.parse(payload)),
  };
  page.window = page;
  page.navigator = { clipboard: new Clipboard() };
  vm.createContext(page);
  const flush = async () => {
    await new Promise((r) => setImmediate(r));
    while (timers.length) timers.shift()();
    await new Promise((r) => setImmediate(r));
  };
  return { page, calls, listeners, flush, run: (src) => vm.runInContext(src, page) };
}

test("every hook is a script a page can run", () => {
  for (const src of [SELECT_HOOK, CLIP_HOOK, MENU_HOOK]) assert.doesNotThrow(() => new vm.Script(src));
});

test("the clip hook reports a write once Chrome took it, and only once when installed twice", async () => {
  const { page, calls, flush, run } = sandboxPage();
  run(CLIP_HOOK);
  run(CLIP_HOOK);
  const p = page.navigator.clipboard.writeText("abc");
  assert.equal(p, page.navigator.clipboard.last); // the page gets Chrome's own promise
  await p;
  await flush();
  assert.deepEqual(calls, [{ text: "abc" }]);
  const item = { types: ["text/html", "text/plain"], getType: async (t) => ({ text: async () => (t === "text/plain" ? "plain" : "<b>") }) };
  await page.navigator.clipboard.write([{ types: ["image/png"], getType: async () => ({ text: async () => "png" }) }, item]);
  await page.navigator.clipboard.write([{ types: ["image/png"], getType: async () => ({ text: async () => "png" }) }]);
  await flush();
  assert.deepEqual(calls, [{ text: "abc" }, { text: "plain" }]);
});

test("the clip hook reports nothing for a write Chrome refused, or an empty one", async () => {
  const { page, calls, flush, run } = sandboxPage({ reject: true });
  run(CLIP_HOOK);
  await assert.rejects(page.navigator.clipboard.writeText("x"));
  await assert.rejects(page.navigator.clipboard.write([]));
  await flush();
  assert.deepEqual(calls, []);
  const ok = sandboxPage();
  ok.run(CLIP_HOOK);
  await ok.page.navigator.clipboard.writeText("");
  await ok.flush();
  assert.deepEqual(ok.calls, []);
});

test("the clip hook: a trusted copy is the selection, or the page's data when it prevented it; script-made ones are ignored", async () => {
  const { calls, listeners, flush, run } = sandboxPage();
  run(CLIP_HOOK);
  const fire = (type, e) => { for (const fn of listeners[type]) fn(e); };
  const data = (text) => ({ getData: (t) => (t === "text/plain" ? text : "") });
  fire("copy", { isTrusted: true, defaultPrevented: false, clipboardData: data("") });
  fire("cut", { isTrusted: true, defaultPrevented: true, clipboardData: data("own") });
  fire("copy", { isTrusted: false, defaultPrevented: true, clipboardData: data("fake") });
  // Prevented by a listener after the hook's: its data can't be read, so nothing.
  const late = { isTrusted: true, defaultPrevented: false, clipboardData: data("") };
  fire("copy", late);
  late.defaultPrevented = true;
  await flush();
  assert.deepEqual(calls, [{ text: "picked" }, { text: "own" }]);
});

// A page element, as far as the menu hook looks at it.
const node = (tagName, props = {}) => ({
  nodeType: 1, tagName, disabled: false, readOnly: false, isContentEditable: false,
  matches: (sel) => sel === "a[href]" && tagName === "A" && props.href !== undefined,
  ...props,
});

function rightClick(sb, path, { trusted = true, prevented = false } = {}) {
  const e = { isTrusted: trusted, defaultPrevented: prevented, composedPath: () => path };
  for (const fn of sb.listeners.contextmenu) fn(e);
  return e;
}

test("the menu hook reports the link, the image and the selection under a trusted right-click", async () => {
  const sb = sandboxPage({ selection: "chosen words" });
  sb.run(MENU_HOOK);
  sb.run(MENU_HOOK); // installed twice: one listener
  assert.equal(sb.listeners.contextmenu.length, 1);
  const body = node("BODY");
  const a = node("A", { href: "https://a.test/x" });
  const img = node("IMG", { currentSrc: "https://i.test/2x.png", src: "https://i.test/1x.png" });
  rightClick(sb, [img, a, body]);
  rightClick(sb, [node("IMG", { currentSrc: "", src: "http://i.test/only.png" }), body]);
  rightClick(sb, [node("SPAN"), node("A", { href: "javascript:void 0" }), body]);
  await sb.flush();
  assert.deepEqual(sb.calls, [
    { link: "https://a.test/x", image: "https://i.test/2x.png", selection: "chosen words", editable: false },
    { link: null, image: "http://i.test/only.png", selection: "chosen words", editable: false },
    { link: null, image: null, selection: "chosen words", editable: false },
  ]);
});

test("the menu hook says nothing when the page shows its own menu, before or after it, or for a script-made event", async () => {
  const sb = sandboxPage();
  sb.run(MENU_HOOK);
  rightClick(sb, [node("DIV")], { prevented: true });
  rightClick(sb, [node("DIV")], { trusted: false });
  const late = rightClick(sb, [node("DIV")]);
  late.defaultPrevented = true; // a window listener of the page's, after the hook's
  await sb.flush();
  assert.deepEqual(sb.calls, []);
});

test("the menu hook: editable is a text field that takes typing, or contenteditable; no selection is null", async () => {
  const sb = sandboxPage({ selection: "" });
  sb.run(MENU_HOOK);
  const cases = [
    [node("INPUT", { type: "text" }), true],
    [node("INPUT", { type: "search" }), true],
    [node("TEXTAREA"), true],
    [node("DIV", { isContentEditable: true }), true],
    [node("INPUT", { type: "text", disabled: true }), false],
    [node("TEXTAREA", { readOnly: true }), false],
    [node("INPUT", { type: "checkbox" }), false],
    [node("INPUT", { type: "submit" }), false],
    [node("DIV"), false],
  ];
  for (const [el] of cases) rightClick(sb, [el]);
  await sb.flush();
  assert.deepEqual(sb.calls.map((c) => c.editable), cases.map(([, want]) => want));
  assert.ok(sb.calls.every((c) => c.selection === null));
});

test("the menu hook: the selected part of the focused field is the selection", async () => {
  const sb = sandboxPage({ selection: "page words" });
  sb.run(MENU_HOOK);
  sb.page.document.activeElement = { tagName: "INPUT", value: "hello world", selectionStart: 6, selectionEnd: 11 };
  rightClick(sb, [node("INPUT", { type: "text" })]);
  await sb.flush();
  assert.equal(sb.calls[0].selection, "world");
});
