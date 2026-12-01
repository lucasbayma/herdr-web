import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withChrome } from "../helpers/chrome.mjs";
import { recorder } from "../helpers/events.mjs";
import { startSite } from "../fixtures/site.mjs";
import { openPage } from "../../daemon/page.mjs";
import { createFrameStore } from "../../daemon/frames.mjs";

// Headless Chrome cannot show the passkey sheet, and a pending navigator.credentials.get otherwise
// blocks the page's input. The fixtures (test/fixtures/site/webauthn*.html) have login / other /
// abort buttons at y 25 / 85 / 145. WebAuthn needs a secure context and an RP ID that is the host:
// localhost for the page that asks (127.0.0.1 is an IP, never a valid RP ID).

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BTN = { login: 25, other: 85, abort: 145 };

async function setup(t) {
  const browser = await withChrome(t);
  const site = await startSite(t);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-frames-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const frames = createFrameStore({ dir, prefix: "mods/web/.frames" });
  const logs = [];
  const page = await openPage(browser, { tab: "t1", frames, log: (m) => logs.push(m) });
  t.after(() => page.close());
  const rec = recorder();
  await page.attach(rec.emit, { width: 800, height: 600, dpr: 1 });
  const local = (p) => site.url(p).replace("127.0.0.1", "localhost");
  // page.input never waits for Chrome's reply, so a click Chrome drops (the input is blocked) cannot
  // hang the test: its effect never shows, and the bounded poll after it fails the assertion.
  const click = async (x, y) => {
    const m = { op: "mouse", x, y, button: "left", buttons: 1, clickCount: 1, modifiers: 0 };
    await page.input({ ...m, type: "mousePressed" });
    await page.input({ ...m, type: "mouseReleased", buttons: 0 });
  };
  const loaded = async (url, go) => {
    const done = rec.waitFor((e) => e.ev === "state" && e.url === url && e.loading === false);
    await go();
    await done;
  };
  return { browser, site, page, logs, rec, local, click, loaded, sleep };
}

// Reads `expression` in the target `match` picks (the page itself, or an iframe / popup of it).
async function value(browser, match, expression) {
  const { targetInfos } = await browser.send("Target.getTargets");
  const info = targetInfos.find(match);
  assert.ok(info, `no target: ${JSON.stringify(targetInfos.map((i) => [i.type, i.url]))}`);
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId: info.targetId, flatten: true });
  try {
    return (await browser.send("Runtime.evaluate", { expression, returnByValue: true }, sessionId)).result?.value;
  } finally {
    await browser.send("Target.detachFromTarget", { sessionId }).catch(() => {});
  }
}

const poll = async (fn, want, ms = 4000) => {
  const end = Date.now() + ms;
  let v = await fn();
  while (v !== want && Date.now() < end) { await sleep(50); v = await fn(); }
  return v;
};

const read = (browser, page, expression) =>
  browser.send("Runtime.evaluate", { expression, returnByValue: true }, page.sessionId).then((r) => r.result?.value);

test("a pending passkey request does not block the page's input", async (t) => {
  const { browser, page, local, click, loaded } = await setup(t);
  await loaded(local("/webauthn.html"), () => page.navigate(local("/webauthn.html")));
  await click(100, BTN.login);
  assert.equal(await poll(() => read(browser, page, "wa"), "pending"), "pending");
  await sleep(1200); // Chrome blocks input once it has the request
  assert.equal(await read(browser, page, "wa"), "pending", "the request is still waiting");
  await click(100, BTN.other);
  assert.equal(await poll(() => read(browser, page, "others"), 1), 1, "the click on another element arrived");
});

test("the page can abort the pending request: it rejects with AbortError", async (t) => {
  const { browser, page, local, click, loaded } = await setup(t);
  await loaded(local("/webauthn.html"), () => page.navigate(local("/webauthn.html")));
  await click(100, BTN.login);
  await poll(() => read(browser, page, "wa"), "pending");
  await sleep(1200);
  await click(100, BTN.abort); // a site's "try another way"
  assert.equal(await poll(() => read(browser, page, "wa"), "AbortError"), "AbortError");
});

test("a pending request inside a login popup does not block the popup's input", async (t) => {
  const { browser, page, rec, site, local, click, loaded } = await setup(t);
  await loaded(site.url("/webauthn-popup.html"), () => page.navigate(site.url("/webauthn-popup.html")));
  await click(100, 25); // opens the popup, on localhost
  await rec.waitFor((e) => e.ev === "state" && e.popup === true && e.url === local("/webauthn.html"));
  const popup = (i) => i.type === "page" && i.url === local("/webauthn.html");
  await click(100, BTN.login);
  assert.equal(await poll(() => value(browser, popup, "wa"), "pending"), "pending");
  await sleep(1200);
  await click(100, BTN.other);
  assert.equal(await poll(() => value(browser, popup, "others"), 1), 1, "the popup got the click");
});

test("a cross-site iframe's pending request does not block clicks inside the iframe", async (t) => {
  const { browser, page, local, site, click, loaded } = await setup(t);
  await loaded(site.url("/webauthn-embed.html"), () => page.navigate(site.url("/webauthn-embed.html")));
  const frame = (i) => i.type === "iframe" && i.url === local("/webauthn.html");
  await poll(async () => (await browser.send("Target.getTargets")).targetInfos.some(frame), true);
  await sleep(500); // the iframe's own load
  await click(100, 200 + BTN.login); // the iframe sits at y 200
  assert.equal(await poll(() => value(browser, frame, "wa"), "pending"), "pending");
  await sleep(1200);
  await click(100, 200 + BTN.other);
  assert.equal(await poll(() => value(browser, frame, "others"), 1), 1, "the iframe got the click");
});
