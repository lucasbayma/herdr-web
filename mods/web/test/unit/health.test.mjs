import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCookiesLoaded } from "../../daemon/health.mjs";
import { WebError } from "../../daemon/errors.mjs";

function fakeBrowser(cookies) {
  const calls = [];
  return {
    calls,
    send: async (method, params) => {
      calls.push(method);
      assert.equal(params, undefined);
      return { cookies };
    },
  };
}

test("rows > 0 and zero cookies loaded throws profile", async () => {
  const b = fakeBrowser([]);
  await assert.rejects(checkCookiesLoaded(b, 5), (e) => {
    assert.ok(e instanceof WebError);
    assert.equal(e.code, "profile");
    assert.equal(e.message, "cookies could not be decrypted");
    return true;
  });
  assert.deepEqual(b.calls, ["Storage.getCookies"]);
});

test("rows > 0 and some cookies loaded resolves", async () => {
  const b = fakeBrowser([{ name: "a" }, { name: "b" }, { name: "c" }]);
  await checkCookiesLoaded(b, 5);
  assert.deepEqual(b.calls, ["Storage.getCookies"]);
});

test("rows 0 resolves without calling send", async () => {
  const b = fakeBrowser([]);
  await checkCookiesLoaded(b, 0);
  assert.deepEqual(b.calls, []);
});

test("a reply without a cookies array counts as zero cookies", async () => {
  const b = { send: async () => ({}) };
  await assert.rejects(checkCookiesLoaded(b, 1), { code: "profile" });
});
