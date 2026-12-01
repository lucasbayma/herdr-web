import test from "node:test";
import assert from "node:assert/strict";
import { CLIP_MS, MAX_CLIP_BYTES, clipText, utf8Bytes } from "../../lib/clip.js";

const NOW = 100_000;
const EV = { ev: "clip", tab: "t1", text: "git@github.com:a/b.git" };
const ok = { inputTab: "t1", activatedAt: NOW - 50, now: NOW };

test("clipText: the page on screen, right after the person pressed or typed there", () => {
  assert.equal(CLIP_MS, 5000);
  assert.equal(clipText(EV, ok), EV.text);
  assert.equal(clipText(EV, { ...ok, activatedAt: NOW - CLIP_MS }), EV.text);
});

test("clipText: another tab, no page on screen, no act or an old one: nothing (a page script can call the binding by itself)", () => {
  assert.equal(clipText({ ...EV, tab: "t2" }, ok), null);
  assert.equal(clipText(EV, { ...ok, inputTab: null }), null);
  assert.equal(clipText({ ...EV, tab: null }, { ...ok, inputTab: null }), null);
  assert.equal(clipText(EV, { ...ok, activatedAt: null }), null);
  assert.equal(clipText(EV, { ...ok, activatedAt: NOW - CLIP_MS - 1 }), null);
  assert.equal(clipText(EV, { ...ok, activatedAt: Number.NaN }), null);
  assert.equal(clipText(null, ok), null);
});

test("clipText: a text, not empty, within the daemon's cap", () => {
  assert.equal(MAX_CLIP_BYTES, 1048576);
  for (const text of ["", 5, null, undefined, ["x"]]) assert.equal(clipText({ ...EV, text }, ok), null);
  assert.equal(clipText({ ...EV, text: "a".repeat(MAX_CLIP_BYTES) }, ok)?.length, MAX_CLIP_BYTES);
  assert.equal(clipText({ ...EV, text: "a".repeat(MAX_CLIP_BYTES + 1) }, ok), null);
  assert.equal(clipText({ ...EV, text: "€".repeat(MAX_CLIP_BYTES / 3 + 1) }, ok), null);
});

test("utf8Bytes: as an encoder writes them", () => {
  for (const s of ["", "abc", "ação", "€", "😀", "a😀b", "\ud800", "x\udc00y"]) {
    assert.equal(utf8Bytes(s), Buffer.byteLength(s, "utf8"), JSON.stringify(s));
  }
});
