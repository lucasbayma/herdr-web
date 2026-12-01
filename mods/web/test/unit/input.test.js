import test from "node:test";
import assert from "node:assert/strict";
import {
  buttonBits, windowOrigin, cssPoint, wheelDelta, oneInFlight, mergeWheel, keylogLine, PageInput,
} from "../../lib/input.js";

const none = { shift: false, control: false, alt: false, platform: false, function: false };
// A GPUI pointer event over the page area, which sits at window px (10, 40).
const at = (x, y, extra = {}) => ({ position: { x: x + 10, y: y + 40 }, local_position: { x, y }, modifiers: none, ...extra });
const press = (x, y, extra = {}) => at(x, y, { click_count: 1, ...extra });

// A request that stays in flight until the test answers it.
function pending() {
  const calls = [];
  const request = (op, args) => new Promise((resolve, reject) => calls.push({ op, args, resolve, reject }));
  return { calls, request };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup() {
  const sent = [];
  const req = pending();
  const input = new PageInput({ send: (op, args) => sent.push([op, args]), request: req.request });
  return { input, sent, req };
}

test("buttonBits: CDP's buttons bitmask, left 1, right 2, middle 4; the rest 0", () => {
  assert.equal(buttonBits("left"), 1);
  assert.equal(buttonBits("right"), 2);
  assert.equal(buttonBits("middle"), 4);
  for (const b of ["back", "forward", "none", undefined, null, "toString"]) assert.equal(buttonBits(b), 0);
});

test("windowOrigin: position - local_position, null without both", () => {
  assert.deepEqual(windowOrigin(at(5, 7)), { x: 10, y: 40 });
  assert.equal(windowOrigin({ position: { x: 1, y: 2 } }), null);
  assert.equal(windowOrigin(null), null);
});

test("cssPoint: local_position / zoom; from the origin when local_position is missing", () => {
  assert.deepEqual(cssPoint(at(30, 60), 1.5), { x: 20, y: 40 });
  assert.deepEqual(cssPoint(at(30, 60), 0), { x: 30, y: 60 });
  assert.deepEqual(cssPoint({ position: { x: 40, y: 100 } }, 2, { x: 10, y: 40 }), { x: 15, y: 30 });
  assert.equal(cssPoint({ position: { x: 40, y: 100 } }, 2, null), null);
  // Outside the area (a drag that left it) stays as it is: negative, or past the far edge.
  assert.deepEqual(cssPoint(at(-20, 900), 2), { x: -10, y: 450 });
});

test("wheelDelta: CSS px the page scrolls, -delta / zoom; never -0", () => {
  assert.deepEqual(wheelDelta({ delta: { x: 0, y: -30 } }, 1.5), { dx: 0, dy: 20 });
  assert.deepEqual(wheelDelta({ delta: { x: 12, y: 8 } }, 2), { dx: -6, dy: -4 });
  const z = wheelDelta({ delta: { x: 0, y: 0 } }, 1);
  assert.ok(Object.is(z.dx, 0) && Object.is(z.dy, 0));
  assert.deepEqual(wheelDelta({}, 1), { dx: 0, dy: 0 });
});

test("oneInFlight: one at a time; a newer message replaces the queued one; a failure goes on", async () => {
  const { calls, request } = pending();
  const pipe = oneInFlight((m) => request("x", m));
  pipe.push(1);
  pipe.push(2);
  pipe.push(3);
  assert.deepEqual(calls.map((c) => c.args), [1]);
  assert.equal(pipe.busy, true);
  calls[0].resolve();
  await tick();
  assert.deepEqual(calls.map((c) => c.args), [1, 3]);
  pipe.push(4);
  calls[1].reject(new Error("lost"));
  await tick();
  assert.deepEqual(calls.map((c) => c.args), [1, 3, 4]);
  calls[2].resolve();
  await tick();
  assert.equal(pipe.busy, false);
  pipe.push(5);
  assert.deepEqual(calls.map((c) => c.args), [1, 3, 4, 5]);
  // clear() drops the queued one; the one in flight still finishes.
  pipe.push(6);
  pipe.clear();
  calls[3].resolve();
  await tick();
  assert.equal(calls.length, 4);
  assert.equal(pipe.busy, false);
  // A send that throws counts as answered.
  const boom = oneInFlight(() => { throw new Error("boom"); });
  boom.push(1);
  await tick();
  assert.equal(boom.busy, false);
});

test("oneInFlight with mergeWheel: deltas add up behind the one in flight, at the latest point", async () => {
  const { calls, request } = pending();
  const pipe = oneInFlight((m) => request("wheel", m), mergeWheel);
  pipe.push({ tab: "t1", x: 1, y: 1, dx: 0, dy: 10, modifiers: 0 });
  pipe.push({ tab: "t1", x: 2, y: 2, dx: 1, dy: 15, modifiers: 0 });
  pipe.push({ tab: "t1", x: 3, y: 4, dx: 2, dy: -5, modifiers: 8 });
  calls[0].resolve();
  await tick();
  assert.deepEqual(calls.map((c) => c.args), [
    { tab: "t1", x: 1, y: 1, dx: 0, dy: 10, modifiers: 0 },
    { tab: "t1", x: 3, y: 4, dx: 3, dy: 10, modifiers: 8 },
  ]);
  // Another tab's wheel does not add to this one's.
  assert.deepEqual(mergeWheel({ tab: "t1", x: 0, y: 0, dx: 5, dy: 5, modifiers: 0 }, { tab: "t2", x: 1, y: 1, dx: 1, dy: 1, modifiers: 0 }),
    { tab: "t2", x: 1, y: 1, dx: 1, dy: 1, modifiers: 0 });
});

test("press and release: CSS px, button, buttons, clickCount and modifiers; released once", () => {
  const { input, sent } = setup();
  assert.equal(input.press("t1", "left", press(30, 60, { click_count: 2, modifiers: { ...none, shift: true } }), 1.5), true);
  assert.deepEqual(sent, [["mouse", { tab: "t1", type: "mousePressed", x: 20, y: 40, button: "left", buttons: 1, clickCount: 2, modifiers: 8 }]]);
  // The area's on_mouse_up and the window's on_window_mouse_up both see this release: one goes.
  assert.equal(input.release("t1", "left", press(33, 66, { click_count: 2 }), 1.5), true);
  assert.equal(input.release("t1", "left", press(33, 66, { click_count: 2 }), 1.5), false);
  assert.deepEqual(sent.slice(1), [["mouse", { tab: "t1", type: "mouseReleased", x: 22, y: 44, button: "left", buttons: 0, clickCount: 2, modifiers: 0 }]]);
  // A release whose press was not made here is not the page's.
  assert.equal(input.release("t1", "right", press(1, 1), 1), false);
  assert.equal(sent.length, 2);
});

test("right presses go too; buttons carry every button still held", () => {
  const { input, sent } = setup();
  input.press("t1", "left", press(1, 2), 1);
  input.press("t1", "right", press(1, 2), 1);
  input.release("t1", "left", press(1, 2), 1);
  input.release("t1", "right", press(1, 2), 1);
  assert.deepEqual(sent.map(([, a]) => [a.type, a.button, a.buttons]), [
    ["mousePressed", "left", 1], ["mousePressed", "right", 3], ["mouseReleased", "left", 2], ["mouseReleased", "right", 0],
  ]);
});

test("moves: one request in flight, the newest replaces the queued one; buttons from pressed_button", async () => {
  const { input, sent, req } = setup();
  input.move("t1", at(10, 10), 1);
  input.move("t1", at(11, 11), 1);
  input.move("t1", at(12, 13, { pressed_button: "right" }), 2);
  assert.equal(sent.length, 0); // moves are requests, never fire-and-forget
  assert.deepEqual(req.calls.map((c) => [c.op, c.args]), [
    ["mouse", { tab: "t1", type: "mouseMoved", x: 10, y: 10, button: "none", buttons: 0, clickCount: 0, modifiers: 0 }],
  ]);
  req.calls[0].resolve({});
  await tick();
  assert.deepEqual(req.calls[1].args, { tab: "t1", type: "mouseMoved", x: 6, y: 6.5, button: "right", buttons: 2, clickCount: 0, modifiers: 0 });
  // A button CDP has no name for moves as none.
  req.calls[1].resolve({});
  await tick();
  input.move("t1", at(1, 1, { pressed_button: "back" }), 1);
  assert.deepEqual([req.calls[2].args.button, req.calls[2].args.buttons], ["none", 0]);
});

test("a press or release drops the queued move: it goes after the move in flight, never before a stale one", async () => {
  const { input, sent, req } = setup();
  input.move("t1", at(1, 1), 1);
  input.move("t1", at(2, 2), 1);
  input.press("t1", "left", press(3, 3), 1);
  req.calls[0].resolve({});
  await tick();
  assert.equal(req.calls.length, 1);
  assert.equal(sent.length, 1);
});

test("a left drag follows the pointer out of the area through the window's moves, then its release", async () => {
  const { input, sent, req } = setup();
  input.press("t1", "left", press(50, 50), 1);
  // Over the area both handlers fire; only the window's carries the drag.
  input.move("t1", at(60, 60, { pressed_button: "left" }), 1);
  input.windowMove("t1", at(60, 60, { pressed_button: "left" }), 1);
  input.windowMove("t1", at(-30, 700, { pressed_button: "left" }), 1);
  assert.deepEqual(req.calls.map((c) => [c.args.x, c.args.y, c.args.button, c.args.buttons]), [[60, 60, "left", 1]]);
  req.calls[0].resolve({});
  await tick();
  assert.deepEqual([req.calls[1].args.x, req.calls[1].args.y], [-30, 700]);
  // Released over a terminal: only the window sees it.
  input.windowMove("t1", at(-31, 701, { pressed_button: "left" }), 1);
  assert.equal(input.release("t1", "left", press(-32, 702), 1), true);
  assert.deepEqual(sent.map(([, a]) => [a.type, a.x, a.y]), [["mousePressed", 50, 50], ["mouseReleased", -32, 702]]);
  req.calls[1].resolve({});
  await tick();
  assert.equal(req.calls.length, 2); // the move queued before the release is dropped
  // Window moves with no drag going are not the page's.
  input.windowMove("t1", at(5, 5), 1);
  assert.equal(req.calls.length, 2);
});

test("a drag released outside the window ends on the next move that reports no left button", () => {
  const { input, sent, req } = setup();
  input.press("t1", "left", press(5, 5), 1);
  input.windowMove("t1", at(400, -20), 1);
  assert.deepEqual(sent.map(([, a]) => [a.type, a.button, a.x, a.y]), [["mousePressed", "left", 5, 5], ["mouseReleased", "left", 400, -20]]);
  assert.equal(req.calls.length, 0);
  // Moves over the area are the page's again.
  input.move("t1", at(6, 6), 1);
  assert.equal(req.calls.length, 1);
});

test("wheel: -delta / zoom at the pointer, added up behind the one in flight; returns what it sent", async () => {
  const { input, req } = setup();
  assert.deepEqual(input.wheel("t1", at(20, 40, { delta: { x: 0, y: -60 } }), 2), { dx: 0, dy: 30 });
  assert.deepEqual(input.wheel("t1", at(22, 42, { delta: { x: 0, y: -20 } }), 2), { dx: 0, dy: 10 });
  assert.deepEqual(input.wheel("t1", at(24, 44, { delta: { x: -4, y: -20 }, modifiers: { ...none, shift: true } }), 2), { dx: 2, dy: 10 });
  assert.equal(input.wheel("t1", at(24, 44, { delta: { x: 0, y: 0 } }), 2), null); // nothing to scroll
  assert.deepEqual(req.calls.map((c) => [c.op, c.args]), [["wheel", { tab: "t1", x: 10, y: 20, dx: 0, dy: 30, modifiers: 0 }]]);
  req.calls[0].resolve({});
  await tick();
  assert.deepEqual(req.calls[1].args, { tab: "t1", x: 12, y: 22, dx: 2, dy: 20, modifiers: 8 });
});

test("no tab to send to: nothing goes, keys are Herdr's, and held buttons are dropped", () => {
  const { input, sent, req } = setup();
  input.press("t1", "left", press(5, 5), 1);
  assert.equal(input.press(null, "left", press(5, 5), 1), false);
  assert.equal(input.wheel(null, at(1, 1, { delta: { x: 0, y: 5 } }), 1), null);
  input.move(null, at(1, 1), 1);
  assert.equal(input.key(null, { keystroke: "a", key: "a", key_char: "a", modifiers: none }), null);
  // Back on t1, the press from before is gone: no drag, no release.
  input.windowMove("t1", at(9, 9, { pressed_button: "left" }), 1);
  assert.equal(input.release("t1", "left", press(9, 9), 1), false);
  assert.equal(sent.length, 1);
  assert.equal(req.calls.length, 0);
});

test("another tab drops held buttons and the queued move and wheel", async () => {
  const { input, sent, req } = setup();
  input.wheel("t1", at(1, 1, { delta: { x: 0, y: -10 } }), 1);
  input.wheel("t1", at(1, 1, { delta: { x: 0, y: -10 } }), 1);
  input.press("t1", "left", press(5, 5), 1);
  input.move("t2", at(1, 1), 1);
  req.calls[0].resolve({});
  await tick();
  assert.deepEqual(req.calls.map((c) => [c.op, c.args.tab]), [["wheel", "t1"], ["mouse", "t2"]]);
  assert.equal(input.release("t2", "left", press(5, 5), 1), false);
  assert.equal(sent.length, 1);
});

test("the area's window origin is kept from the latest pointer event", () => {
  const { input, sent } = setup();
  assert.equal(input.origin, null);
  input.move("t1", at(5, 5), 1);
  assert.deepEqual(input.origin, { x: 10, y: 40 });
  input.windowMove("t1", { position: { x: 300, y: 300 }, local_position: { x: 250, y: 200 }, modifiers: none }, 1);
  assert.deepEqual(input.origin, { x: 50, y: 100 });
  input.move(null, { position: { x: 7, y: 7 }, local_position: { x: 0, y: 0 }, modifiers: none }, 1);
  assert.deepEqual(input.origin, { x: 7, y: 7 });
  // Without local_position a press is placed from the origin.
  input.press("t1", "left", { position: { x: 17, y: 27 }, click_count: 1, modifiers: none }, 1);
  assert.deepEqual([sent[0][1].x, sent[0][1].y], [10, 20]);
  assert.deepEqual(input.origin, { x: 7, y: 7 });
});

test("keys: translateKey's ops go out as key, local actions come back, the rest is Herdr's", () => {
  const { input, sent } = setup();
  assert.deepEqual(input.key("t1", { keystroke: "a", key: "a", key_char: "a", modifiers: none }), { sent: true });
  assert.deepEqual(sent.map(([op, a]) => [op, a.tab, a.type, a.key, a.text]), [["key", "t1", "keyDown", "a", "a"], ["key", "t1", "keyUp", "a", undefined]]);
  assert.deepEqual(input.key("t1", { keystroke: "cmd-c", key: "c", modifiers: { ...none, platform: true } }), { local: "copy" });
  assert.equal(input.key("t1", { keystroke: "cmd-t", key: "t", modifiers: { ...none, platform: true } }), null);
  assert.equal(sent.length, 2);
});

test("copy asks the page for its selection; cut then deletes it, only when something was copied", async () => {
  const sent = [];
  const answers = { copy: { text: "olá" } };
  const input = new PageInput({ send: (op, args) => sent.push([op, args]), request: async (op, args) => { sent.push([op, args]); return answers[op]; } });
  assert.equal(await input.copy("t1"), "olá");
  assert.deepEqual(sent, [["copy", { tab: "t1" }]]);
  sent.length = 0;
  assert.equal(await input.copy("t1", { cut: true }), "olá");
  assert.deepEqual(sent.map(([op, a]) => [op, a.type, a.key, a.code, a.keyCode, a.modifiers]), [
    ["copy", undefined, undefined, undefined, undefined, undefined],
    ["key", "rawKeyDown", "Delete", "Delete", 46, 0],
    ["key", "keyUp", "Delete", "Delete", 46, 0],
  ]);
  sent.length = 0;
  answers.copy = { text: "" };
  assert.equal(await input.copy("t1", { cut: true }), "");
  assert.deepEqual(sent.map(([op]) => op), ["copy"]); // no selection: Delete would eat a character
  // A dropped request (no page, lost connection) copies nothing.
  const lost = new PageInput({ send: () => {}, request: async () => { throw Object.assign(new Error("lost"), { dropped: true }); } });
  assert.equal(await lost.copy("t1", { cut: true }), "");
  const none2 = new PageInput({ send: () => {}, request: async () => null });
  assert.equal(await none2.copy("t1"), "");
});

test("paste inserts the clipboard's text; an empty clipboard sends nothing", () => {
  const { input, sent } = setup();
  assert.equal(input.paste("t1", "colado\n2"), true);
  for (const v of ["", undefined, null]) assert.equal(input.paste("t1", v), false);
  assert.equal(input.paste(null, "x"), false);
  assert.deepEqual(sent, [["text", { tab: "t1", text: "colado\n2" }]]);
});

test("keylogLine: the last key's keystroke, key and key_char", () => {
  assert.equal(keylogLine(null), "keystroke — · key — · key_char —");
  assert.equal(keylogLine({ keystroke: "alt-e", key: "e", key_char: "´" }), 'keystroke alt-e · key e · key_char "´"');
  assert.equal(keylogLine({ keystroke: "cmd-c", key: "c" }), "keystroke cmd-c · key c · key_char —");
});

test("copy logs a refusal (not a dropped request) instead of swallowing it", async () => {
  const logs = [];
  const refused = Object.assign(new Error("bad"), { code: "bad_request" });
  const input = new PageInput({ send: () => {}, request: async () => { throw refused; }, log: (where, e) => logs.push([where, e]) });
  assert.equal(await input.copy("t1", { cut: true }), "");
  assert.deepEqual(logs, [["copy", refused]]);
  const quiet = new PageInput({ send: () => {}, request: async () => { throw Object.assign(new Error("lost"), { dropped: true }); }, log: (w, e) => logs.push([w, e]) });
  assert.equal(await quiet.copy("t1"), "");
  assert.equal(logs.length, 1);
});

test("a right release lost outside the window ends on the next window move that reports no right button", () => {
  const { input, sent, req } = setup();
  input.press("t1", "right", press(5, 5), 1);
  input.windowMove("t1", at(6, 6, { pressed_button: "right" }), 1); // still held
  assert.equal(sent.length, 1);
  input.windowMove("t1", at(300, -10), 1);
  assert.deepEqual(sent.map(([, a]) => [a.type, a.button, a.buttons, a.x, a.y]), [
    ["mousePressed", "right", 2, 5, 5],
    ["mouseReleased", "right", 0, 300, -10],
  ]);
  assert.equal(input.release("t1", "right", press(300, -10), 1), false); // once
  assert.equal(req.calls.length, 0); // a right press is not a drag: no window moves go
  // A left drag with right held too: a move reporting left releases the lost right, the drag goes on.
  input.press("t1", "right", press(1, 1), 1);
  input.press("t1", "left", press(1, 1), 1);
  input.windowMove("t1", at(2, 2, { pressed_button: "left" }), 1);
  assert.deepEqual(sent.slice(2).map(([, a]) => [a.type, a.button]), [["mousePressed", "right"], ["mousePressed", "left"], ["mouseReleased", "right"]]);
  assert.equal(req.calls.length, 1);
});
