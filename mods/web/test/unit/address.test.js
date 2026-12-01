import test from "node:test";
import assert from "node:assert/strict";
import { normalizeUrl, pushRecent } from "../../lib/address.js";
test("normalizeUrl", () => {
  assert.equal(normalizeUrl("claude.ai/x"), "https://claude.ai/x");
  assert.equal(normalizeUrl("http://a.b"), "http://a.b");
  assert.equal(normalizeUrl("como fazer pão"), "https://www.google.com/search?q=como%20fazer%20p%C3%A3o");
  assert.equal(normalizeUrl("  "), null);
  assert.equal(normalizeUrl(null), null);
});
test("pushRecent", () => {
  assert.deepEqual(pushRecent(["b", "a"], "a"), ["a", "b"]);
  assert.equal(pushRecent(Array.from({ length: 8 }, (_, i) => `u${i}`), "new").length, 8);
  assert.deepEqual(pushRecent(["a"], "about:blank"), ["a"]);
  assert.deepEqual(pushRecent(["a"], ""), ["a"]);
});
test("host:port addresses are http", () => {
  assert.equal(normalizeUrl("localhost"), "http://localhost");
  assert.equal(normalizeUrl("localhost:3000"), "http://localhost:3000");
  assert.equal(normalizeUrl("localhost:3000/x"), "http://localhost:3000/x");
  assert.equal(normalizeUrl("127.0.0.1:8080"), "http://127.0.0.1:8080");
  assert.equal(normalizeUrl("meu-app.local:5173/a?b=1"), "http://meu-app.local:5173/a?b=1");
  assert.equal(normalizeUrl("localhost foo"), "https://www.google.com/search?q=localhost%20foo");
  assert.equal(normalizeUrl("claude.ai"), "https://claude.ai");
});
test("pushRecent accepts a missing list", () => {
  assert.deepEqual(pushRecent(undefined, "a"), ["a"]);
  assert.deepEqual(pushRecent(null, "a"), ["a"]);
  assert.deepEqual(pushRecent(null, ""), []);
});
