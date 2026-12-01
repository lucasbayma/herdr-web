import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withChrome } from "../helpers/chrome.mjs";
import { recorder } from "../helpers/events.mjs";
import { startSite } from "../fixtures/site.mjs";
import { openPage, READ_MS } from "../../daemon/page.mjs";
import { createFrameStore, imageDims } from "../../daemon/frames.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b) => Math.abs(a - b) <= 1;

async function poll(fn, ok, ms = 5000) {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v) && Date.now() < end) { await sleep(50); v = await fn(); }
  return v;
}

async function setup(t, { dpr = 1, vp = { width: 800, height: 600, dpr: 1 } } = {}) {
  const browser = await withChrome(t, { dpr });
  const site = await startSite(t);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-frames-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const frames = createFrameStore({ dir, prefix: "mods/web/.frames" });
  const page = await openPage(browser, { tab: "t1", frames, log: () => {} });
  t.after(() => page.close());
  const rec = recorder();
  await page.attach(rec.emit, vp);
  const loaded = rec.waitFor((e) => e.ev === "state" && e.url === site.url("/popup.html") && e.loading === false);
  await page.navigate(site.url("/popup.html"));
  await loaded;
  // The fixtures put the buttons at fixed spots: #open and #done at (50,25)/(50,50), #blank at (50,125).
  const click = async (x, y) => {
    const m = { op: "mouse", x, y, button: "left", buttons: 1, clickCount: 1, modifiers: 0 };
    await page.input({ ...m, type: "mousePressed" });
    await page.input({ ...m, type: "mouseReleased", buttons: 0 });
  };
  const pageTargets = async () =>
    (await browser.send("Target.getTargets")).targetInfos.filter((i) => i.type === "page");
  // Hiding a page makes Chrome's blank parking tab (daemon/front.mjs), and a popup hides the page's
  // own tab: park once now, so the count below holds it and later counts compare like with like.
  await page.detach();
  await page.attach(rec.emit, vp);
  const base = (await pageTargets()).length; // Chrome's own start tab and the parking tab count too
  const fileOf = (p) => path.join(dir, path.basename(p));
  return { browser, site, page, rec, click, pageTargets, base, fileOf };
}

test("a window.open popup shows in place, and the page returns when it closes", async (t) => {
  const { site, page, rec, click } = await setup(t);
  await click(50, 25);
  const shown = await rec.waitFor((e) => e.ev === "state" && e.popup === true && e.url === site.url("/popup-child.html"));
  assert.equal(shown.tab, "t1");
  assert.equal(page.state().popup, true);
  await rec.waitFor((e) => e.ev === "frame" && !!e.path && rec.events.indexOf(e) > rec.events.indexOf(shown)); // the popup streams

  await click(50, 50); // #done inside the popup: window.close()
  const back = await rec.waitFor((e) => e.ev === "state" && e.popup === false && rec.events.indexOf(e) > rec.events.indexOf(shown));
  assert.equal(back.url, site.url("/popup.html"));
  assert.equal(page.state().popup, false);
  await rec.waitFor((e) => e.ev === "frame" && !!e.path && rec.events.indexOf(e) > rec.events.indexOf(back)); // the page streams again
});

test("a login popup at the panel's real size (368x833 at 1.2) is 368 CSS px wide, its frames 442x1000 pixels", async (t) => {
  const panel = { width: 368, height: 833, dpr: 1.2 };
  const { browser, site, rec, click, fileOf } = await setup(t, { dpr: panel.dpr, vp: panel });
  await click(50, 25);
  const shown = await rec.waitFor((e) => e.ev === "state" && e.popup === true && e.url === site.url("/popup-child.html"));
  const since = (e) => rec.events.indexOf(e) > rec.events.indexOf(shown);
  const still = await rec.waitFor((e) => e.ev === "frame" && e.still && since(e), 5000);
  const cast = rec.events.slice(0, rec.events.indexOf(still)).filter((e) => e.ev === "frame" && !e.still && since(e)).at(-1);
  assert.ok(cast, "the popup streamed");
  // The popup's own session (attachToTarget on an auto-attached page answers with that session).
  const popup = (await browser.send("Target.getTargets")).targetInfos.find((i) => i.url === site.url("/popup-child.html"));
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId: popup.targetId, flatten: true });
  const { result } = await browser.send("Runtime.evaluate", { expression: "[innerWidth, innerHeight]", returnByValue: true }, sessionId);
  assert.deepEqual(result.value, [368, 833], "the popup's innerWidth, innerHeight");
  for (const f of [cast, still]) {
    const kind = f.still ? "still" : "cast";
    assert.ok(near(f.w, 368) && near(f.h, 833), `${kind} CSS size ${f.w}x${f.h}`);
    const d = imageDims(await fs.readFile(fileOf(f.path)));
    assert.ok(near(d.w, 442) && near(d.h, 1000), `${kind} pixels ${d.w}x${d.h}`);
  }
});

test("a _blank link opens in the same page", async (t) => {
  const { page, rec, click, pageTargets, base } = await setup(t);
  await click(50, 125);
  const s = await rec.waitFor((e) => e.ev === "state" && e.url.endsWith("/b.html") && e.loading === false);
  assert.equal(s.popup, false);
  assert.equal(page.state().popup, false);
  const targets = await poll(pageTargets, (l) => l.length === base);
  assert.equal(targets.length, base); // no new window is left behind
});

test("closePopup closes the popup", async (t) => {
  const { page, rec, click, pageTargets, site, base } = await setup(t);
  await click(50, 25);
  await rec.waitFor((e) => e.ev === "state" && e.popup === true);
  assert.equal((await pageTargets()).length, base + 1);
  await page.closePopup();
  assert.equal(page.state().popup, false);
  assert.equal(page.state().url, site.url("/popup.html"));
  assert.equal((await poll(pageTargets, (l) => l.length === base)).length, base);
  await page.closePopup(); // nothing open: a no-op
});

test("the page navigating itself closes a popup that is left open", async (t) => {
  const { page, rec, click, pageTargets, site, base } = await setup(t);
  await click(50, 25);
  await rec.waitFor((e) => e.ev === "state" && e.popup === true);
  await page.navigate(site.url("/b.html"));
  const s = await rec.waitFor((e) => e.ev === "state" && e.popup === false && e.url === site.url("/b.html"));
  assert.equal(s.popup, false);
  assert.equal((await poll(pageTargets, (l) => l.length === base)).length, base);
});

test("the popup's first request already says Chrome, not HeadlessChrome", async (t) => {
  const { site, rec, click } = await setup(t);
  await click(50, 25);
  await rec.waitFor((e) => e.ev === "state" && e.popup === true && e.url === site.url("/popup-child.html"));
  const first = site.requests.find((r) => r.path === "/popup-child.html");
  assert.ok(first, "the popup requested its page");
  assert.ok(first.headers["user-agent"], "the request has a user agent");
  assert.doesNotMatch(first.headers["user-agent"], /Headless/);
  assert.doesNotMatch(first.headers["sec-ch-ua"] ?? "", /Headless/);
});

// A call in flight on a login popup's session when the popup goes (the still its last paint asked
// for, the input that closed it) is never answered by Chrome. Nothing may wait for one: after the
// popup closes, no call takes longer than READ_MS and a margin, and the page's next frame comes at once.
test("after a busy login popup closes itself, no call waits on it and the page's next frame comes at once", async (t) => {
  const { browser, site, page, rec, click } = await setup(t);
  const loaded = rec.waitFor((e) => e.ev === "state" && e.url === site.url("/popup.html?busy") && e.loading === false);
  await page.navigate(site.url("/popup.html?busy"));
  await loaded;
  const calls = []; // every call to Chrome, timed
  const send = browser.send;
  browser.send = (method, params, sessionId) => {
    const c = { method, t0: performance.now(), ms: null };
    calls.push(c);
    const p = send.call(browser, method, params, sessionId);
    p.then(() => {}, () => {}).finally(() => { c.ms = performance.now() - c.t0; });
    return p;
  };
  t.after(() => { delete browser.send; });
  const LIMIT = READ_MS + 500;
  for (let i = 1; i <= 3; i++) {
    const m0 = rec.events.length;
    await click(50, 25); // #open
    await rec.waitFor((e) => e.ev === "state" && e.popup === true && rec.events.indexOf(e) >= m0, 5000);
    await sleep(300);
    const mark = calls.length;
    const m1 = rec.events.length;
    await click(50, 50); // #done: paints, is busy for 600 ms, closes itself
    const back = await rec.waitFor((e) => e.ev === "state" && e.popup === false && rec.events.indexOf(e) >= m1, 5000);
    const at = performance.now();
    await rec.waitFor((e) => e.ev === "frame" && rec.events.indexOf(e) > rec.events.indexOf(back), 3000);
    const frameMs = performance.now() - at;
    assert.ok(frameMs < 1000, `close ${i}: the page's next frame came ${Math.round(frameMs)} ms after the popup closed`);
    await sleep(LIMIT + 200);
    const now = performance.now();
    const slow = calls.slice(mark).filter((c) => (c.ms ?? now - c.t0) > LIMIT);
    assert.deepEqual(slow.map((c) => `${c.method} ${c.ms === null ? "still waiting" : `${Math.round(c.ms)} ms`}`), [], `close ${i}`);
  }
});
