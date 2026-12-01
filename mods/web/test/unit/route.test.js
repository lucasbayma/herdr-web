import test from "node:test";
import assert from "node:assert/strict";
import { routeLink, excludeFrom } from "../../lib/route.js";
import { DEFAULT_EXCLUDE } from "../../lib/rules.js";
const click = (url, src = {}) => ({ link: { kind: "url", url }, source: { pane: "w1:p1", tab: "w1:t1", machine: null, ...src } });
const o = { exclude: DEFAULT_EXCLUDE, hasBlock: true };
test("routeLink", () => {
  assert.deepEqual(routeLink(click("https://x.com/a"), o), { action: "open", tab: "w1:t1", url: "https://x.com/a" });
  assert.deepEqual(routeLink(click("https://meet.google.com/abc"), o), { action: "pass" });
  assert.equal(routeLink(click("http://localhost:3000"), o).action, "open");
  assert.deepEqual(routeLink(click("http://localhost:3000", { machine: "dev-vm" }), o), { action: "pass" });
  assert.equal(routeLink(click("https://x.com", { machine: "dev-vm" }), o).action, "open");
  assert.deepEqual(routeLink(click("https://x.com"), { exclude: [], hasBlock: false }), { action: "pass" });
  assert.deepEqual(routeLink(click("https://x.com", { tab: null }), o), { action: "pass" });
  assert.deepEqual(routeLink({ link: { kind: "file", path: "/a" }, source: {} }, o), { action: "pass" });
  assert.deepEqual(routeLink(undefined, o), { action: "pass" });
});
test("excludeFrom", () => {
  assert.deepEqual(excludeFrom('{"exclude":["a.com",3]}'), ["a.com"]);
  assert.deepEqual(excludeFrom("nope"), DEFAULT_EXCLUDE);
  assert.deepEqual(excludeFrom("{}"), DEFAULT_EXCLUDE);
});
