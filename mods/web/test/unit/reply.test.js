import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_OPTIONS, MAX_LABEL, MAX_MESSAGE, REOPEN_MS, PRESS_MS, DIALOG_BURST, BURST_MS, QUIET_MS,
  Asks, newReply, takeReply, nextSeq, clampSelected, nextEnabled, selectPopup, dialogChoices,
} from "../../lib/reply.js";
import { DIALOG_TITLE, LEAVE_TITLE, OK, CANCEL, LEAVE, STAY } from "../../ui/copy.js";

test("a reply is taken once", () => {
  const r = newReply("dialog", { tab: "A", accept: true }, 1000);
  assert.equal(takeReply(r, 0), r);
  assert.equal(takeReply(r, r.seq), null);
  assert.equal(takeReply(null, 0), null);
});

test("newReply: the fields, its kind, and a seq after the reply already there", () => {
  assert.deepEqual(newReply("select", { tab: "A", token: "k", index: 2 }, 1000), { tab: "A", token: "k", index: 2, seq: 1000, kind: "select" });
  // A clock that went back, or two answers in one ms: still newer than the last one.
  assert.equal(newReply("dialog", { tab: "A" }, 1000, { seq: 5000 }).seq, 5001);
  assert.equal(newReply("dialog", { tab: "A" }, 9000, { seq: 5000 }).seq, 9000);
  assert.equal(newReply("dialog", { seq: 1, kind: "x" }, 1000).kind, "dialog");
  assert.equal(nextSeq(null, 7), 7);
  assert.equal(nextSeq({ seq: "9" }, 7), 7);
  assert.equal(nextSeq({ seq: 9 }, 7), 10);
});

test("takeReply: only a well-formed seq newer than the last", () => {
  assert.equal(takeReply({ seq: "5" }, 0), null);
  assert.equal(takeReply({ seq: Number.NaN }, 0), null);
  assert.equal(takeReply({ seq: 4 }, 5), null);
  assert.deepEqual(takeReply({ seq: 6 }, 5), { seq: 6 });
  assert.deepEqual(takeReply({ seq: 6 }, undefined), { seq: 6 });
});

test("clampSelected: the page's index inside [-1, count)", () => {
  assert.equal(clampSelected(2, 5), 2);
  assert.equal(clampSelected(-1, 5), -1);
  assert.equal(clampSelected(-7, 5), -1);
  assert.equal(clampSelected(9, 5), 4);
  assert.equal(clampSelected(1.5, 5), -1);
  assert.equal(clampSelected("2", 5), -1);
  assert.equal(clampSelected(0, 0), -1);
});

test("nextEnabled: the next option that can be picked, either way, or -1", () => {
  const o = [{ disabled: true }, { disabled: false }, { disabled: true }, { disabled: false }];
  assert.equal(nextEnabled(o, -1, 1), 1);
  assert.equal(nextEnabled(o, 1, 1), 3);
  assert.equal(nextEnabled(o, 3, 1), -1);
  assert.equal(nextEnabled(o, 3, -1), 1);
  assert.equal(nextEnabled(o, 1, -1), -1);
  assert.equal(nextEnabled([], -1, 1), -1);
});

test("dialogChoices: alert has OK only, beforeunload is Leave/Stay, the rest OK/Cancel", () => {
  assert.deepEqual(dialogChoices("alert"), { title: DIALOG_TITLE, buttons: [{ label: OK, accept: true }] });
  assert.deepEqual(dialogChoices("confirm"), { title: DIALOG_TITLE, buttons: [{ label: CANCEL, accept: false }, { label: OK, accept: true }] });
  assert.deepEqual(dialogChoices("prompt"), dialogChoices("confirm"));
  assert.deepEqual(dialogChoices("beforeunload"), { title: LEAVE_TITLE, buttons: [{ label: STAY, accept: false }, { label: LEAVE, accept: true }] });
  assert.deepEqual(dialogChoices(undefined), dialogChoices("confirm"));
});

const AREA = { width: 400, height: 600 };
const ORIGIN = { x: 800, y: 100 };

test("selectPopup: under the select, at its width, in window px", () => {
  const s = selectPopup({ origin: ORIGIN, rect: { x: 20, y: 40, w: 200, h: 24 }, zoom: 1, area: AREA, count: 3 });
  assert.deepEqual(s.at, { x: 820, y: 164 });
  assert.equal(s.width, 200);
  assert.equal(s.height, 3 * 26 + 8);
  // Zoom: CSS px are written px; the window's are zoom times bigger.
  const z = selectPopup({ origin: ORIGIN, rect: { x: 20, y: 40, w: 200, h: 24 }, zoom: 1.5, area: { width: 600, height: 900 }, count: 3 });
  assert.deepEqual(z.at, { x: 830, y: 196 });
});

test("selectPopup: above when it does not fit below; a long list scrolls; narrow and wide selects are bounded", () => {
  const low = selectPopup({ origin: ORIGIN, rect: { x: 0, y: 540, w: 100, h: 24 }, zoom: 1, area: AREA, count: 4 });
  assert.equal(low.at.y, 100 + 540 - (4 * 26 + 8));
  const long = selectPopup({ origin: ORIGIN, rect: { x: 0, y: 0, w: 100, h: 24 }, zoom: 1, area: AREA, count: 400 });
  assert.equal(long.height, 320);
  assert.equal(long.width, 160);
  assert.equal(selectPopup({ origin: ORIGIN, rect: { x: 0, y: 0, w: 5000, h: 24 }, zoom: 1, area: AREA, count: 1 }).width, 420);
});

test("selectPopup: a rect the page made up stays inside the page area, finite and non-negative", () => {
  const far = selectPopup({ origin: ORIGIN, rect: { x: 1e308, y: -1e308, w: Number.NaN, h: Infinity }, zoom: 2, area: AREA, count: 2 });
  assert.ok(Number.isFinite(far.at.x) && Number.isFinite(far.at.y));
  assert.ok(far.at.x >= ORIGIN.x && far.at.x <= ORIGIN.x + AREA.width);
  assert.ok(far.at.y >= ORIGIN.y && far.at.y <= ORIGIN.y + AREA.height);
  const neg = selectPopup({ origin: { x: 0, y: 0 }, rect: { x: -500, y: -500, w: 100, h: 10 }, zoom: 1, area: null, count: 2 });
  assert.deepEqual(neg.at, { x: 0, y: 0 });
  const huge = selectPopup({ origin: { x: 0, y: 0 }, rect: { x: 1e308, y: 1e308, w: 100, h: 10 }, zoom: 4, area: null, count: 2 });
  assert.ok(Number.isFinite(huge.at.x) && Number.isFinite(huge.at.y));
  // No origin yet: at the pointer, which just clicked the select.
  assert.equal(selectPopup({ origin: null, rect: { x: 0, y: 0, w: 100, h: 10 }, zoom: 1, area: AREA, count: 2 }).at, "pointer");
  assert.equal(selectPopup({ origin: { x: Number.NaN, y: 0 }, rect: {}, zoom: 1, area: AREA, count: 2 }).at, "pointer");
});

function harness({ lastSeq = 0, clock = { now: 5000 } } = {}) {
  const opened = [];
  const closed = [];
  const answers = [];
  const logs = [];
  let n = 0;
  const asks = new Asks({
    open: (spec) => { opened.push(spec); return `o${++n}`; },
    close: (id) => closed.push(id),
    answer: (op, args) => answers.push([op, args]),
    lastSeq,
    now: () => clock.now,
    log: (where, e) => logs.push([where, e?.message ?? e]),
  });
  return { asks, opened, closed, answers, logs };
}

const DIALOG = { ev: "dialog", tab: "A", type: "confirm", message: "Sure?", defaultPrompt: "" };

test("a page dialog opens one modal dialog overlay of this mod, with a token of its own", () => {
  const { asks, opened } = harness();
  asks.dialog(DIALOG);
  assert.equal(opened.length, 1);
  const { props, ...spec } = opened[0];
  assert.deepEqual({ mod: spec.mod, kind: spec.kind, modal: spec.modal }, { mod: "web", kind: "dialog", modal: true });
  assert.ok(spec.width > 0 && spec.height > 0);
  const { token, ...rest } = props;
  assert.deepEqual(rest, { role: "dialog", tab: "A", type: "confirm", message: "Sure?", defaultPrompt: "" });
  assert.ok(typeof token === "string" && token !== "");
});

test("the dialog's answer is sent once: accept, and the text only for a prompt's OK", () => {
  const { asks, opened, answers } = harness();
  asks.dialog({ ...DIALOG, type: "prompt", defaultPrompt: "x" });
  const token = opened[0].props.token;
  const r = newReply("dialog", { tab: "A", token, accept: true, text: "typed" }, 6000);
  asks.reply(r);
  asks.reply(r);
  assert.deepEqual(answers, [["dialog", { tab: "A", accept: true, text: "typed" }]]);
  asks.dialog(DIALOG);
  asks.reply(newReply("dialog", { tab: "A", token: opened[1].props.token, accept: false, text: "no" }, 7000));
  assert.deepEqual(answers[1], ["dialog", { tab: "A", accept: false }]);
  asks.dialog(DIALOG);
  asks.reply(newReply("dialog", { tab: "A", token: opened[2].props.token, accept: true, text: "ignored" }, 8000));
  assert.deepEqual(answers[2], ["dialog", { tab: "A", accept: true }]);
});

test("the same dialog again (the daemon repeats a pending one on each show) keeps the open overlay", () => {
  const { asks, opened, closed, answers } = harness();
  asks.dialog(DIALOG);
  asks.dialog({ ...DIALOG });
  assert.equal(opened.length, 1);
  assert.deepEqual(closed, []);
  assert.deepEqual(answers, []);
});

test("the same dialog replayed REOPEN_MS after its overlay opened is opened again, unanswered: the old answer may be lost", () => {
  const clock = { now: 5000 };
  const { asks, opened, closed, answers } = harness({ clock });
  assert.equal(REOPEN_MS, 2000);
  asks.dialog(DIALOG);
  clock.now = 5000 + REOPEN_MS - 1;
  asks.dialog({ ...DIALOG }); // a burst of the same replay: the overlay is up
  assert.equal(opened.length, 1);
  clock.now = 5000 + REOPEN_MS;
  asks.dialog({ ...DIALOG });
  assert.deepEqual(closed, ["o1"]); // gone already, or replaced: either way only the new one answers
  assert.deepEqual(answers, []); // the daemon still has it pending: no Cancel
  assert.equal(opened.length, 2);
  assert.deepEqual({ ...opened[1].props, token: null }, { ...opened[0].props, token: null });
  assert.notEqual(opened[1].props.token, opened[0].props.token);
  asks.dialog({ ...DIALOG }); // the reopened one counts from now
  assert.equal(opened.length, 2);
  asks.reply(newReply("dialog", { tab: "A", token: opened[0].props.token, accept: false }, 6000));
  assert.deepEqual(answers, []);
  asks.reply(newReply("dialog", { tab: "A", token: opened[1].props.token, accept: true }, 6001));
  assert.deepEqual(answers, [["dialog", { tab: "A", accept: true }]]);
});

test("another tab's dialog replaces the open one, which is answered Cancel; its late answer is not sent", () => {
  const { asks, opened, closed, answers } = harness();
  asks.dialog(DIALOG);
  const old = opened[0].props.token;
  asks.dialog({ ...DIALOG, tab: "B" });
  assert.deepEqual(closed, ["o1"]);
  assert.deepEqual(answers, [["dialog", { tab: "A", accept: false }]]);
  assert.equal(opened.length, 2);
  assert.equal(opened[1].props.tab, "B");
  // The replaced overlay's close() writes its Cancel: it answers nothing now.
  asks.reply(newReply("dialog", { tab: "A", token: old, accept: false }, 6000));
  assert.equal(answers.length, 1);
  asks.reply(newReply("dialog", { tab: "B", token: opened[1].props.token, accept: true }, 7000));
  assert.deepEqual(answers[1], ["dialog", { tab: "B", accept: true }]);
});

test("a different dialog of the same tab replaces the open one unanswered (the daemon has only the new one)", () => {
  const { asks, opened, closed, answers } = harness();
  asks.dialog(DIALOG);
  asks.dialog({ ...DIALOG, message: "Again?" });
  assert.deepEqual(closed, ["o1"]);
  assert.deepEqual(answers, []);
  asks.reply(newReply("dialog", { tab: "A", token: opened[0].props.token, accept: false }, 6000));
  assert.deepEqual(answers, []);
});

test("replies: one already there at start, a malformed one, or none open answer nothing", () => {
  const { asks, opened, answers } = harness({ lastSeq: 9000 });
  asks.dialog(DIALOG);
  const token = opened[0].props.token;
  asks.reply(newReply("dialog", { tab: "A", token, accept: true }, 8000));
  asks.reply({ kind: "dialog", tab: "A", token, accept: true });
  asks.reply(null);
  assert.deepEqual(answers, []);
  asks.reply(newReply("dialog", { tab: "A", token, accept: true }, 9500));
  assert.equal(answers.length, 1);
  asks.reply(newReply("dialog", { tab: "A", token, accept: true }, 9600)); // answered already
  assert.equal(answers.length, 1);
});

test("a dialog loop: after 3 within 5 s, a tab's dialogs are answered Cancel with no overlay for 10 s", () => {
  const clock = { now: 5000 };
  const { asks, opened, answers } = harness({ clock });
  assert.deepEqual([DIALOG_BURST, BURST_MS, QUIET_MS], [3, 5000, 10000]);
  const alert = { ev: "dialog", tab: "A", type: "alert", message: "loop", defaultPrompt: "" };
  const answerOpen = () => asks.reply(newReply("dialog", { tab: "A", token: opened.at(-1).props.token, accept: true }, clock.now));
  for (let i = 0; i < DIALOG_BURST; i++) {
    asks.dialog(alert); // answered at once, and the page alerts again
    answerOpen();
    clock.now += 100;
  }
  assert.equal(opened.length, 3);
  asks.dialog(alert);
  assert.equal(opened.length, 3, "the 4th opens no overlay");
  assert.deepEqual(answers.at(-1), ["dialog", { tab: "A", accept: false }]);
  // Another tab is not held back; nor is a beforeunload, which only the person's navigation raises.
  asks.dialog({ ...alert, tab: "B" });
  assert.equal(opened.length, 4);
  asks.reply(newReply("dialog", { tab: "B", token: opened.at(-1).props.token, accept: true }, clock.now));
  asks.dialog({ ...alert, type: "beforeunload", message: "" });
  assert.equal(opened.length, 5);
  asks.reply(newReply("dialog", { tab: "A", token: opened.at(-1).props.token, accept: false }, clock.now));
  const quietFrom = clock.now;
  clock.now = quietFrom + QUIET_MS - 1;
  const before = answers.length;
  asks.dialog({ ...alert, type: "confirm", message: "still?" });
  assert.equal(opened.length, 5);
  assert.deepEqual(answers.slice(before), [["dialog", { tab: "A", accept: false }]]);
  clock.now = quietFrom + QUIET_MS;
  asks.dialog(alert);
  assert.equal(opened.length, 6, "after the quiet time the page may ask again");
});

test("a muted dialog of the tab whose overlay is open closes that overlay: the daemon has only the new one", () => {
  const clock = { now: 5000 };
  const { asks, opened, closed, answers } = harness({ clock });
  for (let i = 0; i < DIALOG_BURST; i++) asks.dialog({ ...DIALOG, message: `m${i}` }); // each replaces the last
  assert.equal(opened.length, 3);
  asks.dialog({ ...DIALOG, message: "m3" });
  assert.deepEqual(closed, ["o1", "o2", "o3"]);
  assert.deepEqual(answers, [["dialog", { tab: "A", accept: false }]]);
  asks.reply(newReply("dialog", { tab: "A", token: opened[2].props.token, accept: true }, 6000));
  assert.equal(answers.length, 1, "the closed overlay's late answer is not sent");
});

test("a dialog's message is capped as rendered; an event without a tab opens nothing", () => {
  const { asks, opened } = harness();
  asks.dialog({ ...DIALOG, message: "x".repeat(MAX_MESSAGE + 10), defaultPrompt: "y".repeat(MAX_MESSAGE + 10) });
  assert.equal(opened[0].props.message.length, MAX_MESSAGE);
  assert.equal(opened[0].props.defaultPrompt.length, MAX_MESSAGE);
  asks.dialog({ ...DIALOG, tab: "" });
  asks.dialog(null);
  assert.equal(opened.length, 1);
});

const SELECT = {
  ev: "select", tab: "A", token: "s1", selected: 1,
  options: [{ label: "One", disabled: false }, { label: "Two", disabled: false }, { label: "Off", disabled: true }],
  rect: { x: 20, y: 40, w: 200, h: 24 },
};
const PLACE = { origin: ORIGIN, zoom: 1, area: AREA };
const PRESSED = 5000; // the panel's press on the select, at the harness clock

test("a select list opens only right after a press this panel sent; else its token is answered -1", () => {
  const clock = { now: 5000 };
  const { asks, opened, answers } = harness({ clock });
  assert.equal(PRESS_MS, 1000);
  // A page script calling the hook's binding by itself: no press at all.
  asks.select(SELECT, PLACE, null);
  asks.select({ ...SELECT, token: "s2" }, PLACE, undefined);
  // A press too long ago.
  asks.select({ ...SELECT, token: "s3" }, PLACE, clock.now - PRESS_MS - 1);
  assert.deepEqual(opened, []);
  assert.deepEqual(answers, [
    ["select", { tab: "A", token: "s1", index: -1 }],
    ["select", { tab: "A", token: "s2", index: -1 }],
    ["select", { tab: "A", token: "s3", index: -1 }],
  ]);
  asks.select({ ...SELECT, token: "s4" }, PLACE, clock.now - PRESS_MS);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].props.token, "s4");
  assert.equal(answers.length, 3);
});

test("a select opens a popup list under it, with its options and the selected one", () => {
  const { asks, opened } = harness();
  asks.select(SELECT, PLACE, PRESSED);
  assert.equal(opened.length, 1);
  const { props, ...spec } = opened[0];
  assert.deepEqual(spec, { mod: "web", kind: "popup", at: { x: 820, y: 164 }, width: 200, height: 3 * 26 + 8 });
  assert.deepEqual(props, { role: "select", tab: "A", token: "s1", options: SELECT.options, selected: 1 });
});

test("the select's options are capped and cleaned, the selected index clamped; no options opens nothing", () => {
  const { asks, opened } = harness();
  const many = Array.from({ length: MAX_OPTIONS + 5 }, (_, i) => ({ label: `${i}`.padEnd(MAX_LABEL + 5, "x"), disabled: i === 3 ? 1 : undefined }));
  asks.select({ ...SELECT, options: [...many, "junk"], selected: 9999 }, PLACE, PRESSED);
  const p = opened[0].props;
  assert.equal(p.options.length, MAX_OPTIONS);
  assert.equal(p.options[0].label.length, MAX_LABEL);
  assert.equal(p.options[3].disabled, true);
  assert.equal(p.options[4].disabled, false);
  assert.equal(p.selected, MAX_OPTIONS - 1);
  asks.select({ ...SELECT, token: "s2", options: [] }, PLACE, PRESSED);
  asks.select({ ...SELECT, token: "", options: SELECT.options }, PLACE, PRESSED);
  assert.equal(opened.length, 1);
});

test("clicking an option sends its index once; a disabled or unknown index, or an old token, sends nothing", () => {
  const { asks, opened, closed, answers } = harness();
  asks.select(SELECT, PLACE, PRESSED);
  asks.reply(newReply("select", { tab: "A", token: "s1", index: 2 }, 6000)); // disabled
  asks.reply(newReply("select", { tab: "A", token: "s1", index: 7 }, 6001));
  asks.reply(newReply("select", { tab: "A", token: "other", index: 0 }, 6002));
  assert.deepEqual(answers, []);
  asks.reply(newReply("select", { tab: "A", token: "s1", index: 0 }, 6003));
  assert.deepEqual(answers, [["select", { tab: "A", token: "s1", index: 0 }]]);
  asks.reply(newReply("select", { tab: "A", token: "s1", index: 1 }, 6004));
  assert.equal(answers.length, 1);
  // A newer select replaces an open list, which leaves its select unchanged.
  asks.select({ ...SELECT, token: "s2" }, PLACE, PRESSED);
  asks.select({ ...SELECT, token: "s3" }, PLACE, PRESSED);
  assert.deepEqual(closed, ["o2"]);
  assert.equal(opened.length, 3);
  assert.equal(answers.length, 1);
});

test("a file chooser asks the picker once and sends what it gave; a cancel or a failure sends []", async () => {
  const { asks, answers, logs } = harness();
  const asked = [];
  await asks.files({ ev: "filechooser", tab: "A", token: "f1", multiple: true }, async (o) => { asked.push(o); return ["/tmp/a.txt", 3, "/tmp/b.txt"]; });
  await asks.files({ ev: "filechooser", tab: "A", token: "f2", multiple: false }, async (o) => { asked.push(o); return null; });
  await asks.files({ ev: "filechooser", tab: "A", token: "f3", multiple: false }, async () => { throw new Error("picker broke"); });
  assert.deepEqual(asked, [{ multiple: true }, { multiple: false }]);
  assert.deepEqual(answers, [
    ["files", { tab: "A", token: "f1", paths: ["/tmp/a.txt", "/tmp/b.txt"] }],
    ["files", { tab: "A", token: "f2", paths: [] }],
    ["files", { tab: "A", token: "f3", paths: [] }],
  ]);
  assert.deepEqual(logs, [["files", "picker broke"]]);
});

test("a chooser repeated while its picker is open, or just answered, is not asked again", async () => {
  const { asks, answers } = harness();
  let release;
  let picks = 0;
  const pick = () => { picks++; return new Promise((resolve) => { release = resolve; }); };
  const ev = { ev: "filechooser", tab: "A", token: "f1", multiple: false };
  const first = asks.files(ev, pick);
  await asks.files({ ...ev }, pick);
  await asks.files({ ...ev, token: "f2" }, pick); // one picker at a time: the daemon holds it for the next show
  assert.equal(picks, 1);
  release(["/tmp/a"]);
  await first;
  await asks.files({ ...ev }, pick);
  assert.equal(picks, 1);
  assert.deepEqual(answers, [["files", { tab: "A", token: "f1", paths: ["/tmp/a"] }]]);
  await asks.files({ ev: "filechooser", tab: "", token: "f9" }, pick);
  assert.equal(picks, 1);
});
