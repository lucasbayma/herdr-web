import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withChrome } from "../helpers/chrome.mjs";
import { recorder } from "../helpers/events.mjs";
import { startSite } from "../fixtures/site.mjs";
import { openPage, READ_MS } from "../../daemon/page.mjs";
import { createFrameStore } from "../../daemon/frames.mjs";

// A hidden page is a background tab: not the tab in front and not emulated as focused, so Chrome
// throttles it (and keeps its audio playing). The fixture counts requestAnimationFrame callbacks.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VP = { width: 800, height: 600, dpr: 1 };

async function setup(t) {
  const browser = await withChrome(t);
  const site = await startSite(t);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-frames-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const frames = createFrameStore({ dir, prefix: "mods/web/.frames" });
  const logs = [];
  const open = async (url, tab) => {
    const page = await openPage(browser, { tab, frames, log: (m) => logs.push(m) });
    t.after(() => page.close());
    const rec = recorder();
    const loaded = rec.waitFor((e) => e.ev === "state" && e.url === url && e.loading === false, 8000);
    await page.attach(rec.emit, VP);
    await page.navigate(url);
    await loaded;
    await page.detach();
    return { page, rec, ev: (expression, sessionId = page.sessionId) => evaluate(browser, sessionId, expression) };
  };
  // A page opened and loaded but never shown, as when a tab's page is restored in the background.
  const openUnshown = async (url, tab) => {
    const page = await openPage(browser, { tab, frames, log: (m) => logs.push(m) });
    t.after(() => page.close());
    await browser.send("Page.navigate", { url }, page.sessionId);
    await sleep(500);
    return { page, ev: (expression) => evaluate(browser, page.sessionId, expression) };
  };
  return { browser, site, logs, open, openUnshown };
}

async function evaluate(browser, sessionId, expression) {
  const r = await browser.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sessionId);
  return r.result?.value;
}

// Input is fire and forget: wait for its effect.
async function settle(fn, what, ms = 3000) {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) assert.fail(`${what} did not reach the page`);
    await sleep(50);
  }
}

// rAF callbacks per second over `ms`.
async function rate(ev, ms = 1000) {
  const a = await ev("window.rafCount");
  await sleep(ms);
  return ((await ev("window.rafCount")) - a) / (ms / 1000);
}

test("a detached page is hidden and throttled; attached again it is visible and runs", async (t) => {
  const { site, open } = await setup(t);
  const { page, rec, ev } = await open(site.url("/raf.html"), "A");
  assert.equal(await ev("document.visibilityState"), "hidden", "detached");
  assert.ok((await rate(ev)) <= 2, "hidden page's rAF rate");
  const mark = rec.events.length;
  await page.attach(rec.emit, VP);
  assert.equal(await ev("document.visibilityState"), "visible", "attached");
  assert.ok((await rate(ev)) > 20, "shown page's rAF rate");
  await rec.waitFor((e) => e.ev === "frame" && rec.events.indexOf(e) >= mark, 3000);
  await page.detach();
  assert.equal(await ev("document.visibilityState"), "hidden", "detached again");
});

test("switching pages in one Chrome leaves the new one in front and the old one hidden", async (t) => {
  const { site, open } = await setup(t);
  const A = await open(site.url("/raf.html"), "A");
  const B = await open(site.url("/raf.html"), "B");
  await A.page.attach(A.rec.emit, VP);
  assert.deepEqual([await A.ev("document.visibilityState"), await B.ev("document.visibilityState")], ["visible", "hidden"]);
  // The mod detaches the old tab and attaches the new one, in either order or at once.
  await Promise.all([A.page.detach(), B.page.attach(B.rec.emit, VP)]);
  assert.deepEqual([await A.ev("document.visibilityState"), await B.ev("document.visibilityState")], ["hidden", "visible"], "A to B");
  await Promise.all([B.page.attach(B.rec.emit, VP), A.page.detach()]); // already so; again
  await Promise.all([A.page.attach(A.rec.emit, VP), B.page.detach()]);
  assert.deepEqual([await A.ev("document.visibilityState"), await B.ev("document.visibilityState")], ["visible", "hidden"], "B to A");
  await Promise.all([B.page.attach(B.rec.emit, VP), A.page.detach()]);
  assert.deepEqual([await A.ev("document.visibilityState"), await B.ev("document.visibilityState")], ["hidden", "visible"], "A to B, detach last");
});

test("a late detach of the old page never takes the front from the next one", async (t) => {
  const { site, open } = await setup(t);
  const A = await open(site.url("/raf.html"), "A");
  const B = await open(site.url("/raf.html"), "B");
  await A.page.attach(A.rec.emit, VP);
  await B.page.attach(B.rec.emit, VP);
  await A.page.detach();
  assert.equal(await B.ev("document.visibilityState"), "visible");
  assert.equal(await A.ev("document.visibilityState"), "hidden");
});

test("audio keeps playing while the page is hidden", async (t) => {
  const { site, open } = await setup(t);
  const { page, rec, ev } = await open(site.url("/audio.html"), "A");
  await page.attach(rec.emit, VP);
  await ev("document.querySelector('#play').click(); 0");
  for (let i = 0; i < 50 && (await ev("document.title")) !== "playing"; i++) await sleep(100);
  assert.equal(await ev("document.title"), "playing");
  await page.detach();
  assert.equal(await ev("document.visibilityState"), "hidden");
  // The tone is short and loops, so currentTime wraps: sum the steps between samples, wrap-aware,
  // sampled from here (a hidden page's own timers are throttled). Real time is 1 s per second.
  const tone = (x) => ev(`document.querySelector('#tone').${x}`);
  const d = await tone("duration");
  let last = await tone("currentTime");
  let played = 0;
  const start = Date.now();
  while (Date.now() - start < 2000) {
    await sleep(100);
    const now = await tone("currentTime");
    played += (now - last + d) % d;
    last = now;
  }
  const elapsed = (Date.now() - start) / 1000;
  assert.equal(await tone("paused"), false, "still playing");
  assert.ok(played > elapsed * 0.8, `played ${played.toFixed(2)} s in ${elapsed.toFixed(2)} s of a hidden page (tone ${d.toFixed(2)} s)`);
});

test("a click and a key reach the page after it was hidden and shown again", async (t) => {
  const { site, open } = await setup(t);
  const { page, rec, ev } = await open(site.url("/raf.html"), "A");
  await page.attach(rec.emit, VP);
  const m = { op: "mouse", x: 50, y: 25, button: "left", buttons: 1, clickCount: 1, modifiers: 0 };
  await page.input({ ...m, type: "mousePressed" });
  await page.input({ ...m, type: "mouseReleased", buttons: 0 });
  await settle(async () => (await ev("window.clicks")) === 1, "click");
  await page.input({ op: "mouse", type: "mousePressed", x: 50, y: 110, button: "left", buttons: 1, clickCount: 1, modifiers: 0 });
  await page.input({ op: "mouse", type: "mouseReleased", x: 50, y: 110, button: "left", buttons: 0, clickCount: 1, modifiers: 0 });
  await page.input({ op: "key", type: "keyDown", key: "x", code: "KeyX", text: "x", modifiers: 0 });
  await page.input({ op: "key", type: "keyUp", key: "x", code: "KeyX", modifiers: 0 });
  await settle(async () => (await ev("document.querySelector('#t').value")) === "x", "typed key");
  assert.equal(await ev("document.hasFocus()"), true, "focused while shown");
});

// Not hidden: a login popup is a window of its own, so Chrome keeps it visible whatever the tab order
// is, and minimizing a popup's window and restoring it closed Chrome in a probe. A popup is short
// lived. What must hold: it loses focus emulation, the opener hides, and showing it again works.
test("a login popup survives the page being detached and attached again", async (t) => {
  const { site, open, logs } = await setup(t);
  const { page, rec, ev } = await open(site.url("/popup.html"), "A");
  await page.attach(rec.emit, VP);
  const m = { op: "mouse", x: 50, y: 25, button: "left", buttons: 1, clickCount: 1, modifiers: 0 };
  await page.input({ ...m, type: "mousePressed" });
  await page.input({ ...m, type: "mouseReleased", buttons: 0 });
  await rec.waitFor((e) => e.ev === "state" && e.popup === true);
  assert.equal(await popupState(ev), "visible", "popup shown");
  await page.detach();
  assert.equal(await ev("document.visibilityState"), "hidden");
  await page.attach(rec.emit, VP);
  assert.equal(await popupState(ev), "visible", "popup shown again");
  assert.deepEqual(logs.filter((l) => l.startsWith("tab order")), [], "no tab order trouble");
});

// The popup's visibilityState, read through the handle the opener kept (test/fixtures/site/popup.html).
// Never attach to the popup's target from the test: that breaks the page's own session on it.
async function popupState(ev) {
  return ev("window.child.document.visibilityState");
}

test("the parking tab is made again when Chrome loses it, and nothing logs it", async (t) => {
  const { browser, site, open, logs } = await setup(t);
  const { page, rec, ev } = await open(site.url("/raf.html"), "A"); // opened, attached, detached: parked
  const blanks = async () => (await browser.send("Target.getTargets")).targetInfos
    .filter((i) => i.type === "page" && i.url === "about:blank" && i.targetId !== page.targetId);
  const before = await blanks(); // the parking tab, and the blank tab Chrome starts with
  assert.ok(before.length >= 1, "a parking tab");
  for (const b of before) await browser.send("Target.closeTarget", { targetId: b.targetId });
  await sleep(200);
  await page.attach(rec.emit, VP);
  await page.detach();
  assert.equal(await ev("document.visibilityState"), "hidden", "hidden after the parking tab was lost");
  assert.equal((await blanks()).length, 1, "a new parking tab");
  assert.deepEqual(logs.filter((l) => l.startsWith("tab order")), []);
});

test("attach and detach do not wait for a page blocked on a JS dialog", async (t) => {
  const { site, open } = await setup(t);
  const { page, rec, ev } = await open(site.url("/dialogs.html"), "A");
  await page.attach(rec.emit, VP);
  ev("setTimeout(() => alert('x'), 0); 0");
  await rec.waitFor((e) => e.ev === "dialog" && e.type === "alert");
  const timed = async (fn) => { const t0 = Date.now(); await fn(); return Date.now() - t0; };
  const limit = READ_MS * 2 + 1500; // the viewport wait and the emulation wait, plus a margin
  const detach = await timed(() => page.detach());
  assert.ok(detach < limit, `detach took ${detach} ms`);
  const attach = await timed(() => page.attach(rec.emit, VP));
  assert.ok(attach < limit, `attach took ${attach} ms`);
});

test("closing the shown page leaves a page that was never shown hidden", async (t) => {
  const { site, open } = await setup(t);
  const X = await open(site.url("/raf.html"), "X");
  const Y = await open(site.url("/raf.html"), "Y");
  const Z = await open(site.url("/raf.html"), "Z");
  await Y.page.attach(Y.rec.emit, VP);
  await Y.page.close();
  await sleep(300);
  for (const [name, p] of [["X", X], ["Z", Z]]) {
    assert.equal(await p.ev("document.visibilityState"), "hidden", `${name} after Y closed`);
    assert.ok((await rate(p.ev)) <= 2, `${name} rAF rate`);
  }
});

test("a login popup that causes the first park: adopted, takes input, closes, and the page is back", async (t) => {
  const { browser, site } = await setup(t);
  // A page shown at once after it opened (openPage parked it as it settled, showing it fronted it):
  // the popup then hides its tab again, the common first-login path.
  const fresh = await openPage(browser, { tab: "F", frames: createFrameStore({ dir: await fs.mkdtemp(path.join(os.tmpdir(), "web-test-frames-")), prefix: "mods/web/.frames" }), log: () => {} });
  t.after(() => fresh.close());
  const r2 = recorder();
  const loaded = r2.waitFor((e) => e.ev === "state" && e.url === site.url("/popup.html") && e.loading === false, 8000);
  await fresh.attach(r2.emit, VP);
  await fresh.navigate(site.url("/popup.html"));
  await loaded;
  const fev = (x) => evaluate(browser, fresh.sessionId, x);
  const m = { op: "mouse", x: 50, y: 25, button: "left", buttons: 1, clickCount: 1, modifiers: 0 };
  await fresh.input({ ...m, type: "mousePressed" });
  await fresh.input({ ...m, type: "mouseReleased", buttons: 0 });
  await r2.waitFor((e) => e.ev === "state" && e.popup === true && e.url.endsWith("/popup-child.html"));
  const mark = r2.events.length;
  await fresh.input({ ...m, y: 50, type: "mousePressed" }); // #done inside the popup: window.close()
  await fresh.input({ ...m, y: 50, type: "mouseReleased", buttons: 0 });
  await r2.waitFor((e) => e.ev === "state" && e.popup === false && r2.events.indexOf(e) >= mark, 5000);
  await r2.waitFor((e) => e.ev === "frame" && r2.events.indexOf(e) >= mark + 1, 5000);
  assert.equal(await fev("document.visibilityState"), "visible", "the page is back in front");
});

// B's new tab is in front until openPage settles and A is activated again (several pages reopening
// after a profile or refresh restart do this). Chrome then sizes A's surface anew from its window
// (casts of 403x602 px for 800x600, for good): every frame of A must stay at the viewport's size.
// A animates, so it casts all along.
test("a page opened while another is shown comes up hidden, and the shown one stays in front", async (t) => {
  const { site, open, openUnshown } = await setup(t);
  const A = await open(site.url("/anim.html"), "A");
  const shown = A.rec.events.length;
  await A.page.attach(A.rec.emit, VP);
  await A.rec.waitFor((e) => e.ev === "frame" && A.rec.events.indexOf(e) >= shown, 3000);
  await sleep(300);
  const mark = A.rec.events.length;
  const B = await openUnshown(site.url("/raf.html"), "B"); // never shown
  await sleep(300);
  const frames = A.rec.events.slice(mark).filter((e) => e.ev === "frame");
  assert.ok(frames.length > 0, "A kept casting while B opened");
  const off = frames.filter((e) => Math.abs(e.w - VP.width) > 1 || Math.abs(e.h - VP.height) > 1);
  assert.deepEqual(off.map((e) => `${e.w}x${e.h}${e.still ? " still" : ""}`), [], `A's frames while B opened, viewport ${VP.width}x${VP.height}`);
  assert.equal(await A.ev("document.visibilityState"), "visible", "A is still the shown one");
  assert.equal(await B.ev("document.visibilityState"), "hidden", "B");
  assert.ok((await rate(B.ev)) <= 2, "B's rAF rate");
});

// Every frame the panel gets is at the viewport's size, the first one included. A tab back from the
// background used to cast its first frame at a stale width (about 401 CSS px for 800).
const sized = (e, what) => assert.ok(Math.abs(e.w - VP.width) <= 1 && Math.abs(e.h - VP.height) <= 1, `${what}: first frame ${e.w}x${e.h}, viewport ${VP.width}x${VP.height}`);

test("the first frame after every re-attach is at the viewport size", async (t) => {
  const { site, open } = await setup(t);
  const { page } = await open(site.url("/tall.html"), "A");
  for (let i = 1; i <= 12; i++) {
    const rec = recorder();
    await page.attach(rec.emit, VP);
    const first = await rec.waitFor((e) => e.ev === "frame", 5000);
    sized(first, `attach ${i}`);
    await sleep(150);
    for (const e of rec.events.filter((e) => e.ev === "frame")) sized(e, `attach ${i}, any frame`);
    await page.detach();
    await sleep(150);
  }
});

// The 400 ms fallback is the one guarantee that a shown page is never left blank. A viewer at dpr 2
// on this Chrome at dpr 1, with no in-place scale, gets casts of 800x600 px: 400x300 CSS px, which
// never fit its 800x600 viewport, so every cast is dropped until the fallback accepts what comes.
test("a page whose casts never fit the viewport still gets a frame and a still, every time it is shown", async (t) => {
  const { site, open } = await setup(t);
  const { page } = await open(site.url("/tall.html"), "A");
  const MISMATCH = { width: 800, height: 600, dpr: 2 };
  for (let i = 1; i <= 4; i++) {
    const rec = recorder();
    await page.attach(rec.emit, MISMATCH);
    const first = await rec.waitFor((e) => e.ev === "frame", 3000);
    // 400 CSS px wide: not a cast that fit, so it came through the fallback.
    assert.ok(Math.abs(first.w - 400) <= 1 && Math.abs(first.h - 300) <= 1, `attach ${i}: first frame ${first.w}x${first.h}`);
    await rec.waitFor((e) => e.ev === "frame" && e.still, 3000);
    await page.detach();
    await sleep(150);
  }
});

test("the first frame after a login popup closes is at the viewport size, every time", async (t) => {
  const { site, open } = await setup(t);
  const { page, rec } = await open(site.url("/popup.html"), "A");
  await page.attach(rec.emit, VP);
  const click = async (y) => {
    const m = { op: "mouse", x: 50, y, button: "left", buttons: 1, clickCount: 1, modifiers: 0 };
    await page.input({ ...m, type: "mousePressed" });
    await page.input({ ...m, type: "mouseReleased", buttons: 0 });
  };
  for (let i = 1; i <= 10; i++) {
    const mark = rec.events.length;
    await click(25); // #open
    await rec.waitFor((e) => e.ev === "state" && e.popup === true && rec.events.indexOf(e) >= mark, 5000);
    await sleep(200);
    const closed = rec.events.length;
    await click(50); // #done inside the popup: window.close()
    const back = await rec.waitFor((e) => e.ev === "state" && e.popup === false && rec.events.indexOf(e) >= closed, 5000);
    const first = await rec.waitFor((e) => e.ev === "frame" && rec.events.indexOf(e) > rec.events.indexOf(back), 5000);
    sized(first, `popup ${i}`);
    await sleep(200);
  }
});
