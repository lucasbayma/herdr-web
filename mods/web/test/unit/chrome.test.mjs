import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchChrome } from "../../daemon/chrome.mjs";

const FAKE = fileURLToPath(new URL("../fixtures/fake-chrome.mjs", import.meta.url));

async function fakeChrome(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-fake-chrome-"));
  const browser = await launchChrome({ userDataDir: path.join(root, "udd"), chromeBin: FAKE, pidFile: path.join(root, "chrome.pid"), cacheDir: path.join(root, "cache") });
  t.after(async () => { try { await browser.close(); } finally { await fs.rm(root, { recursive: true, force: true }); } });
  return browser;
}

const settled = (p, ms = 1000) => Promise.race([
  p.then(() => "answered", (e) => `failed: ${e.message}`),
  new Promise((r) => setTimeout(() => r("still waiting"), ms)),
]);

// Chrome never answers a call in flight on a session whose target goes away (a login popup closing
// while a still is taken of it): the call fails when the session detaches, not after 30 s.
test("a call in flight on a session that detaches fails at once; other sessions' calls wait on", async (t) => {
  const browser = await fakeChrome(t);
  const popup = browser.send("Test.hold", {}, "POPUP");
  const page = browser.send("Test.hold", {}, "PAGE");
  const top = browser.send("Test.hold");
  await browser.send("Test.detach", { sessionId: "POPUP" });
  assert.equal(await settled(popup), "failed: Test.hold: its target is gone");
  assert.equal(await popup.catch((e) => [e.code, e.gone]).then((r) => JSON.stringify(r)), '["browser",true]', "a browser error, marked gone");
  assert.equal(await settled(page, 200), "still waiting");
  assert.equal(await settled(top, 200), "still waiting");
});

test("a child session's detach, reported on its parent's session, fails the child's calls only", async (t) => {
  const browser = await fakeChrome(t);
  const child = browser.send("Test.hold", {}, "FRAME");
  const parent = browser.send("Test.hold", {}, "PAGE");
  await browser.send("Test.detach", { sessionId: "FRAME", parent: "PAGE" });
  assert.equal(await settled(child), "failed: Test.hold: its target is gone");
  assert.equal(await settled(parent, 200), "still waiting");
});

test("listeners still hear Target.detachedFromTarget", async (t) => {
  const browser = await fakeChrome(t);
  const heard = [];
  browser.on("Target.detachedFromTarget", (p, sid) => heard.push([p.sessionId, sid ?? null]));
  await browser.send("Test.detach", { sessionId: "POPUP" });
  await browser.send("Browser.getVersion"); // the event came before this answer
  assert.deepEqual(heard, [["POPUP", null]]);
});
