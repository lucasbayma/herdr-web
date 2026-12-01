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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setup(t, { width = 800, height = 600 } = {}) {
  const browser = await withChrome(t);
  const site = await startSite(t);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-frames-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const frames = createFrameStore({ dir, prefix: "mods/web/.frames" });
  const page = await openPage(browser, { tab: "t1", frames, log: () => {} });
  t.after(() => page.close());
  const rec = recorder();
  await page.attach(rec.emit, { width, height, dpr: 1 });
  const states = () => rec.events.filter((e) => e.ev === "state");
  const settled = (url) => rec.waitFor((e) => e.ev === "state" && e.url === url && e.loading === false);
  const evalIn = async (expression) =>
    (await browser.send("Runtime.evaluate", { expression, returnByValue: true }, page.sessionId)).result.value;
  const go = async (p) => {
    const done = settled(site.url(p));
    await page.navigate(site.url(p));
    return done;
  };
  return { browser, site, page, rec, states, settled, evalIn, go };
}

async function poll(fn, ok, ms = 1500) {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v) && Date.now() < end) { await sleep(50); v = await fn(); }
  return v;
}

test("navigate emits url and title; non-http is refused", async (t) => {
  const { site, page, rec, settled } = await setup(t);
  const done = settled(site.url("/title.html"));
  await page.navigate(site.url("/title.html"));
  const st = await done;
  assert.equal(st.tab, "t1");
  assert.equal(st.title, "Título");
  assert.equal(page.state().url, site.url("/title.html"));
  assert.equal(page.state().popup, false);
  assert.ok(rec.events.some((e) => e.ev === "state" && e.url === site.url("/title.html")));
  await assert.rejects(page.navigate("file:///etc/hosts"), { code: "bad_request" });
  await assert.rejects(page.navigate("javascript:alert(1)"), { code: "bad_request" });
});

test("back and forward walk the history", async (t) => {
  const { site, page, rec, go } = await setup(t);
  await go("/a.html");
  await go("/b.html");
  rec.events.length = 0;
  await page.back();
  let st = await rec.waitFor((e) => e.ev === "state" && e.url === site.url("/a.html") && e.loading === false);
  assert.equal(st.canForward, true);
  assert.equal(st.canBack, false);
  rec.events.length = 0;
  await page.forward();
  st = await rec.waitFor((e) => e.ev === "state" && e.url === site.url("/b.html") && e.loading === false);
  assert.equal(st.canBack, true);
  assert.equal(st.canForward, false);
  await page.forward(); // at the end: a no-op
  await page.reload();
  await rec.waitFor((e) => e.ev === "state" && e.url === site.url("/b.html") && e.loading === false);
});

test("typed text reaches the focused input, accents included", async (t) => {
  const { page, go, evalIn } = await setup(t);
  await go("/form.html");
  await page.input({ op: "text", text: "ação é" });
  await page.input({ op: "key", type: "keyDown", key: "a", code: "KeyA", keyCode: 65, text: "a", modifiers: 0 });
  await page.input({ op: "key", type: "keyUp", key: "a", code: "KeyA", keyCode: 65, modifiers: 0 });
  assert.equal(await poll(() => evalIn("document.querySelector('#name').value"), (v) => v === "ação éa"), "ação éa");
});

test("Cmd+A selects all and copy returns the selection", async (t) => {
  const { page, go, evalIn } = await setup(t);
  await go("/form.html");
  await page.input({ op: "text", text: "ação é" });
  await page.input({ op: "key", type: "keyDown", key: "a", code: "KeyA", keyCode: 65, text: "a", modifiers: 0 });
  await poll(() => evalIn("document.querySelector('#name').value"), (v) => v === "ação éa");
  await page.input({ op: "key", type: "rawKeyDown", key: "a", code: "KeyA", keyCode: 65, modifiers: 4, commands: ["selectAll"] });
  assert.equal(await poll(() => page.copy(), (v) => v === "ação éa"), "ação éa");
});

test("a click focuses the element under it", async (t) => {
  const { page, go, evalIn } = await setup(t);
  await go("/form.html");
  assert.equal(await evalIn("document.activeElement.id"), "name");
  const r = await evalIn("(() => { const b = document.querySelector('#t').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()");
  const m = { op: "mouse", x: r[0], y: r[1], button: "left", buttons: 1, clickCount: 1, modifiers: 0 };
  await page.input({ ...m, type: "mousePressed" });
  await page.input({ ...m, type: "mouseReleased", buttons: 0 });
  assert.equal(await poll(() => evalIn("document.activeElement.id"), (v) => v === "t"), "t");
});

test("the wheel scrolls the root, and maxY is the scroll range", async (t) => {
  const { page, rec, go } = await setup(t, { width: 800, height: 600 });
  await go("/tall.html");
  const last = rec.events.filter((e) => e.ev === "state").at(-1);
  assert.equal(last.maxY, 4400);
  await page.input({ op: "wheel", x: 100, y: 100, dx: 0, dy: 300, modifiers: 0 });
  assert.equal(await poll(() => page.scrollY(), (v) => v === 300, 1000), 300);
  await page.scrollTo(1000);
  assert.equal(await page.scrollY(), 1000);
});

test("an inner scroller reports maxY 0", async (t) => {
  const { rec, go } = await setup(t);
  await go("/inner-scroll.html");
  assert.equal(rec.events.filter((e) => e.ev === "state").at(-1).maxY, 0);
});

test("a network error shows Chrome's own error page", async (t) => {
  const { page, rec } = await setup(t);
  await page.navigate("http://127.0.0.1:1/"); // resolves: no reject
  const st = await rec.waitFor((e) => e.ev === "state" && e.url === "http://127.0.0.1:1/" && e.loading === false);
  assert.equal(st.tab, "t1");
});

test("a root with overflow hidden reports maxY 0", async (t) => {
  const { rec, go } = await setup(t);
  await go("/overflow-hidden.html");
  assert.equal(rec.events.filter((e) => e.ev === "state").at(-1).maxY, 0);
});

test("a pushState that grows the page emits the new url and maxY", async (t) => {
  const { site, rec, go, evalIn } = await setup(t, { width: 800, height: 600 });
  assert.equal((await go("/push.html")).maxY, 0);
  await evalIn("document.querySelector('#grow').click()");
  const st = await rec.waitFor((e) => e.ev === "state" && e.url === site.url("/pushed") && e.maxY > 0);
  assert.equal(st.maxY, 3000 + (await evalIn("document.querySelector('#grow').offsetHeight")) - 600);
});

test("a navigation to a shorter page does not keep the old maxY", async (t) => {
  const { site, page, rec, go } = await setup(t);
  await go("/tall.html");
  rec.events.length = 0;
  await page.navigate(site.url("/a.html"));
  const first = await rec.waitFor((e) => e.ev === "state" && e.url === site.url("/a.html"));
  assert.equal(first.maxY, 0);
});

test("resize to a shorter height grows maxY", async (t) => {
  const { page, rec, go } = await setup(t, { width: 800, height: 600 });
  await go("/tall.html");
  await page.resize({ width: 800, height: 400, dpr: 1 });
  const st = await rec.waitFor((e) => e.ev === "state" && e.maxY === 4600);
  assert.equal(st.tab, "t1");
});

test("content that grew after load shows in maxY once the user wheels", async (t) => {
  const { page, rec, go, evalIn } = await setup(t);
  await go("/a.html");
  await sleep(600);
  await evalIn("document.body.append(Object.assign(document.createElement('div'), { style: 'height: 3000px' }))");
  rec.events.length = 0;
  await page.input({ op: "wheel", x: 100, y: 100, dx: 0, dy: 100, modifiers: 0 });
  const st = await rec.waitFor((e) => e.ev === "state" && e.maxY > 0);
  assert.ok(st.maxY > 2000);
});
