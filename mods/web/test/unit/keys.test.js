import test from "node:test";
import assert from "node:assert/strict";
import { translateKey, mods, keyCodeFor, codeFor } from "../../lib/keys.js";
const cmd = { platform: true };
test("local actions", () => {
  for (const [k, key, l] of [["cmd-c", "c", "copy"], ["cmd-v", "v", "paste"], ["cmd-x", "x", "cut"], ["cmd-l", "l", "address"], ["cmd-r", "r", "reload"], ["cmd-[", "[", "back"], ["cmd-]", "]", "forward"]])
    assert.deepEqual(translateKey({ keystroke: k, key, modifiers: cmd }, "t"), { local: l });
});
test("text key", () => {
  const e = translateKey({ keystroke: "é", key: "e", key_char: "é", modifiers: {} }, "t");
  assert.deepEqual(e.send.map((o) => [o.type, o.text]), [["keyDown", "é"], ["keyUp", undefined]]);
  assert.equal(e.send[0].tab, "t");
  assert.equal(e.send[0].keyCode, 69);
});
test("edit commands", () => {
  const a = translateKey({ keystroke: "cmd-a", key: "a", modifiers: cmd }, "t");
  assert.deepEqual(a.send[0].commands, ["selectAll"]);
  assert.deepEqual(a.send.map((o) => o.type), ["rawKeyDown", "keyUp"]);
  assert.equal(a.send[0].modifiers, 4);
  assert.deepEqual(translateKey({ keystroke: "cmd-shift-z", key: "z", modifiers: { platform: true, shift: true } }, "t").send[0].commands, ["redo"]);
  assert.deepEqual(translateKey({ keystroke: "cmd-z", key: "z", modifiers: cmd }, "t").send[0].commands, ["undo"]);
});
test("named keys", () => {
  assert.equal(translateKey({ keystroke: "enter", key: "enter", modifiers: {} }, "t").send[0].text, "\r");
  assert.equal(translateKey({ keystroke: "space", key: "space", modifiers: {} }, "t").send[0].text, " ");
  const bs = translateKey({ keystroke: "backspace", key: "backspace", modifiers: {} }, "t").send;
  assert.deepEqual(bs.map((o) => o.type), ["rawKeyDown", "keyUp"]);
  assert.equal(bs[0].keyCode, 8);
  const ce = translateKey({ keystroke: "ctrl-enter", key: "enter", modifiers: { control: true } }, "t").send[0];
  assert.equal(ce.type, "rawKeyDown");
  assert.equal(ce.text, undefined);
});
test("ctrl+letter, other, cmd", () => {
  const c = translateKey({ keystroke: "ctrl-a", key: "a", modifiers: { control: true } }, "t").send;
  assert.deepEqual(c.map((o) => o.type), ["rawKeyDown", "keyUp"]);
  assert.equal(c[0].modifiers, 2);
  assert.equal(translateKey({ keystroke: "cmd-t", key: "t", modifiers: cmd }, "t"), null);
  assert.equal(translateKey({ keystroke: "cmd-up-x", key: "up", modifiers: cmd }, "t"), null);
  assert.equal(translateKey({ keystroke: "cmd-delete", key: "delete", modifiers: cmd }, "t"), null);
  assert.equal(translateKey({ keystroke: "f5", key: "f5", modifiers: {} }, "t"), null);
});
test("helpers", () => {
  assert.equal(mods({ alt: true, control: true, platform: true, shift: true }), 15);
  assert.equal(mods(undefined), 0);
  assert.equal(keyCodeFor("a"), 65);
  assert.equal(keyCodeFor("5"), 53);
  assert.equal(keyCodeFor("é"), 0);
  assert.equal(codeFor("a"), "KeyA");
  assert.equal(codeFor("5"), "Digit5");
  assert.equal(codeFor("["), "");
});

test("Option + composed character drops the Alt bit", () => {
  const s = translateKey({ keystroke: "alt-c", key: "c", key_char: "ç", modifiers: { alt: true } }, "t").send;
  assert.deepEqual(s.map((o) => [o.type, o.text, o.modifiers]), [["keyDown", "ç", 0], ["keyUp", undefined, 0]]);
  assert.equal(translateKey({ keystroke: "alt-shift-c", key: "c", key_char: "Ç", modifiers: { alt: true, shift: true } }, "t").send[0].modifiers, 8);
});
test("Option + named keys keep Alt", () => {
  const s = translateKey({ keystroke: "alt-left", key: "left", modifiers: { alt: true } }, "t").send;
  assert.equal(s[0].modifiers, 1);
  assert.equal(s[0].key, "ArrowLeft");
});
test("named keys with Shift and plain", () => {
  const sl = translateKey({ keystroke: "shift-left", key: "left", modifiers: { shift: true } }, "t").send;
  assert.deepEqual([sl[0].type, sl[0].key, sl[0].modifiers], ["rawKeyDown", "ArrowLeft", 8]);
  const st = translateKey({ keystroke: "shift-tab", key: "tab", modifiers: { shift: true } }, "t").send;
  assert.deepEqual([st[0].type, st[0].key, st[0].keyCode, st[0].modifiers, st[0].text], ["rawKeyDown", "Tab", 9, 8, undefined]);
  assert.deepEqual(translateKey({ keystroke: "escape", key: "escape", modifiers: {} }, "t").send.map((o) => [o.type, o.key, o.keyCode]), [["rawKeyDown", "Escape", 27], ["keyUp", "Escape", 27]]);
  assert.equal(translateKey({ keystroke: "delete", key: "delete", modifiers: {} }, "t").send[0].keyCode, 46);
  assert.equal(translateKey({ keystroke: "down", key: "down", modifiers: {} }, "t").send[0].key, "ArrowDown");
  assert.equal(translateKey({ keystroke: "toString", key: "toString", modifiers: {} }, "t"), null);
});
test("Cmd line navigation edit commands", () => {
  const table = [
    ["cmd-left", "left", {}, "moveToBeginningOfLine", "ArrowLeft", 37, 4],
    ["cmd-right", "right", {}, "moveToEndOfLine", "ArrowRight", 39, 4],
    ["cmd-shift-left", "left", { shift: true }, "moveToBeginningOfLineAndModifySelection", "ArrowLeft", 37, 12],
    ["cmd-shift-right", "right", { shift: true }, "moveToEndOfLineAndModifySelection", "ArrowRight", 39, 12],
    ["cmd-up", "up", {}, "moveToBeginningOfDocument", "ArrowUp", 38, 4],
    ["cmd-down", "down", {}, "moveToEndOfDocument", "ArrowDown", 40, 4],
    ["cmd-shift-up", "up", { shift: true }, "moveToBeginningOfDocumentAndModifySelection", "ArrowUp", 38, 12],
    ["cmd-shift-down", "down", { shift: true }, "moveToEndOfDocumentAndModifySelection", "ArrowDown", 40, 12],
    ["cmd-backspace", "backspace", {}, "deleteToBeginningOfLine", "Backspace", 8, 4],
  ];
  for (const [ks, key, extra, command, k, keyCode, modifiers] of table) {
    const s = translateKey({ keystroke: ks, key, modifiers: { platform: true, ...extra } }, "t").send;
    assert.deepEqual(s.map((o) => o.type), ["rawKeyDown", "keyUp"], ks);
    assert.deepEqual(s[0].commands, [command], ks);
    assert.deepEqual([s[0].key, s[0].code, s[0].keyCode, s[0].modifiers], [k, k, keyCode, modifiers], ks);
    assert.equal(s[1].keyCode, keyCode);
  }
});

// --- Herdr's own shortcuts stay Herdr's (fix round 1) ---
import { heldByHerdr } from "../../lib/keys.js";

// Shaped like a typical keys.json, as keys() lists it.
const KEYS = [
  { section: "global", keys: "ctrl-tab", action: "tab.next" },
  { section: "global", keys: "ctrl-shift-tab", action: "tab.prev" },
  { section: "global", keys: "cmd-t", action: "tab.new" },
  { section: "global", keys: "cmd-1", action: "tab.select:1" },
  { section: "global", keys: "ctrl-1", action: "space.select:1" },
  { section: "global", keys: "cmd-[", action: "agent.prev" },
  { section: "global", keys: "cmd-]", action: "agent.next" },
  { section: "global", keys: "cmd-shift-]", action: "tab.next" },
  { section: "global", keys: "cmd-alt-shift-left", action: "pane.swap:left" },
  { section: "global", keys: "cmd--", action: "app.zoom_out" },
  { section: "global", keys: "cmd-shift-/", action: "app.help" },
  { section: "global", keys: "f2", action: "tab.rename" },
  { section: "terminal", keys: "cmd-c", action: "terminal.copy" },
  { section: "terminal", keys: "cmd-a", action: "terminal.select_all" },
  { section: "layout:my-layout", keys: "ctrl-shift-pagedown", action: "space.next" },
  { section: "layout:my-layout", keys: "ctrl-1", action: "terminal" },
  { section: "layout:other", keys: "ctrl-k", action: "space.next" },
  { section: "mod:web", keys: "cmd-[", action: "web.back" },
  { section: "mod:web-reader", keys: "cmd-]", action: "web-reader.forward" },
];

test("heldByHerdr: a keystroke bound in global or the shown layout's section stays Herdr's", () => {
  for (const ks of ["ctrl-tab", "ctrl-shift-tab", "cmd-t", "cmd-1", "cmd-]", "cmd--", "f2", "ctrl-shift-pagedown"])
    assert.equal(heldByHerdr(ks, KEYS, "my-layout"), true, ks);
  // mod:web binds it too: the keymap runs web.back (nextCommand), so the page leaves it, in any
  // dispatch order: one action. Another mod's section does not count.
  assert.equal(heldByHerdr("cmd-[", KEYS, "my-layout"), true);
  // terminal-only bindings are for terminals: Cmd+C still copies from the page.
  assert.equal(heldByHerdr("cmd-c", KEYS, "my-layout"), false);
  assert.equal(heldByHerdr("cmd-a", KEYS, "my-layout"), false);
  // Another layout's section counts only while that layout shows.
  assert.equal(heldByHerdr("ctrl-shift-pagedown", KEYS, "other"), false);
  assert.equal(heldByHerdr("ctrl-k", KEYS, "my-layout"), false);
  assert.equal(heldByHerdr("ctrl-k", KEYS, "other"), true);
  // The shown layout's section wins over global: "terminal" hands the key to the focused program.
  assert.equal(heldByHerdr("ctrl-1", KEYS, "my-layout"), false);
  assert.equal(heldByHerdr("ctrl-1", KEYS, "other"), true);
  // Unbound keys and typing are the page's.
  for (const ks of ["a", "shift-a", "enter", "cmd-l", "cmd-v", "alt-e"]) assert.equal(heldByHerdr(ks, KEYS, "my-layout"), false, ks);
});

test("heldByHerdr: mod:web binding a key to \"terminal\" hands it to the page, over global", () => {
  const keys = [
    ...KEYS,
    { section: "mod:web", keys: "cmd-l", action: "web.address" },
    { section: "mod:web", keys: "ctrl-tab", action: "terminal" },
    { section: "mod:web", keys: "cmd-f", action: "terminal" },
  ];
  assert.equal(heldByHerdr("cmd-l", keys, "my-layout"), true); // web.address, through command()
  assert.equal(heldByHerdr("ctrl-tab", keys, "my-layout"), false); // global tab.next, but mod:web says the page
  assert.equal(heldByHerdr("cmd-f", keys, "my-layout"), false);
});

test("heldByHerdr: spellings that mean the same keypress match", () => {
  // Modifier order, and macOS's shifted punctuation (cmd-} is cmd-shift-] on a US layout).
  assert.equal(heldByHerdr("alt-cmd-shift-left", KEYS, "my-layout"), true);
  assert.equal(heldByHerdr("shift-alt-cmd-left", KEYS, "my-layout"), true);
  assert.equal(heldByHerdr("cmd-}", KEYS, "my-layout"), true);
  assert.equal(heldByHerdr("cmd-shift-}", KEYS, "my-layout"), true);
  assert.equal(heldByHerdr("cmd-?", KEYS, "my-layout"), true);
  assert.equal(heldByHerdr("cmd-{", KEYS, "my-layout"), false); // cmd-shift-[ is unbound here
  assert.equal(heldByHerdr("ctrl-cmd-]", KEYS, "my-layout"), false);
  assert.equal(heldByHerdr("cmd-alt-left", KEYS, "my-layout"), false);
});

test("heldByHerdr: nothing to go by is nothing held", () => {
  assert.equal(heldByHerdr("ctrl-tab", null, "my-layout"), false);
  assert.equal(heldByHerdr("ctrl-tab", [], "my-layout"), false);
  assert.equal(heldByHerdr(undefined, KEYS, "my-layout"), false);
  assert.equal(heldByHerdr("ctrl-tab", KEYS, null), true); // global still counts
  assert.equal(heldByHerdr("ctrl-tab", [{ section: "global" }, null, { section: "global", keys: 3 }], "x"), false);
});
