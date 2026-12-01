import test from "node:test";
import assert from "node:assert/strict";
import { safeName, uniqueName } from "../../daemon/downloads.mjs";

test("safeName and uniqueName", () => {
  assert.equal(safeName("../x.pdf"), "x.pdf");
  assert.equal(safeName(""), "download");
  assert.equal(safeName(".hidden"), "hidden");
  assert.equal(safeName("a:b\u0001c.txt"), "abc.txt");
  assert.equal(safeName("..\\evil.exe"), "evil.exe");
  assert.equal(safeName("..."), "download");
  assert.equal(safeName(undefined), "download");
  const taken = (n) => ["a.pdf", "a (1).pdf", "b"].includes(n);
  assert.equal(uniqueName("c.pdf", taken), "c.pdf");
  assert.equal(uniqueName("a.pdf", taken), "a (2).pdf");
  assert.equal(uniqueName("b", taken), "b (1)");
});
