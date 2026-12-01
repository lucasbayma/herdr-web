// A page's own copy and the right-click, in a real headless Chrome: the hooks report through their
// bindings, and the page emits `clip` and `menu` while it is shown. Nothing here reads or writes
// the Mac's pasteboard: headless Chrome keeps what pages copy in a clipboard of its own.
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

async function poll(fn, ok, ms = 3000) {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v) && Date.now() < end) { await sleep(50); v = await fn(); }
  return v;
}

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
  const evalIn = async (expression) =>
    (await browser.send("Runtime.evaluate", { expression, returnByValue: true }, page.sessionId)).result.value;
  const go = async (p) => {
    const done = rec.waitFor((e) => e.ev === "state" && e.url === site.url(p) && e.loading === false);
    await page.navigate(site.url(p));
    return done;
  };
  // A real press and release on the element's center (trusted, with user activation).
  const click = async (selector, button = "left") => {
    const [x, y] = await evalIn(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
    const m = { op: "mouse", x, y, button, clickCount: 1, modifiers: 0 };
    await page.input({ ...m, type: "mousePressed", buttons: button === "right" ? 2 : 1 });
    await page.input({ ...m, type: "mouseReleased", buttons: 0 });
  };
  const titled = (v) => poll(() => evalIn("document.title"), (x) => x === v);
  const clips = () => rec.events.filter((e) => e.ev === "clip");
  const menus = () => rec.events.filter((e) => e.ev === "menu");
  return { site, page, rec, logs, evalIn, go, click, titled, clips, menus };
}

test("a copy button's writeText reaches the daemon after a real click", async (t) => {
  const { rec, go, click } = await setup(t);
  await go("/clip.html");
  await click("#write-text");
  const ev = await rec.waitFor((e) => e.ev === "clip");
  assert.deepEqual(ev, { ev: "clip", tab: "t1", text: "from writeText" });
});

test("clipboard.write reports its first text/plain item", async (t) => {
  const { rec, go, click } = await setup(t);
  await go("/clip.html");
  await click("#write-item");
  assert.equal((await rec.waitFor((e) => e.ev === "clip")).text, "from write");
});

test("execCommand('copy') reports the selection Chrome copies, or the page's own data", async (t) => {
  const { rec, go, click, clips } = await setup(t);
  await go("/clip.html");
  await click("#exec");
  assert.equal((await rec.waitFor((e) => e.ev === "clip")).text, "from execCommand");
  await click("#own");
  await rec.waitFor((e) => e.ev === "clip" && e.text === "own data");
  assert.deepEqual(clips().map((e) => e.text), ["from execCommand", "own data"]);
});

test("a script-made copy event, or a copy a later window listener takes over, reports nothing", async (t) => {
  const { rec, go, click, titled, clips } = await setup(t);
  await go("/clip.html");
  await click("#fake");
  await titled("fake");
  await click("#late");
  await titled("late:true");
  await sleep(200);
  // Then a real one: anything from the two before would have come first.
  await click("#write-text");
  await rec.waitFor((e) => e.ev === "clip");
  assert.deepEqual(clips().map((e) => e.text), ["from writeText"]);
});

test("a page that is not shown emits no clip", async (t) => {
  const { page, rec, go, evalIn, clips } = await setup(t);
  await go("/clip.html");
  await page.detach();
  await evalIn(`__herdrWebClip(JSON.stringify({ text: "hidden" }))`);
  await sleep(200);
  assert.deepEqual(clips(), []);
  const rec2 = recorder();
  await page.attach(rec2.emit, { width: 800, height: 600, dpr: 1 });
  await evalIn(`__herdrWebClip(JSON.stringify({ text: "shown" }))`);
  assert.equal((await rec2.waitFor((e) => e.ev === "clip")).text, "shown");
  assert.equal(rec.events.filter((e) => e.ev === "clip").length, 0);
});

test("a right-click on a link asks for the menu with that link", async (t) => {
  const { rec, go, click } = await setup(t);
  await go("/menu.html");
  await click("#link", "right");
  const ev = await rec.waitFor((e) => e.ev === "menu");
  assert.equal(ev.tab, "t1");
  assert.match(ev.token, /^[0-9a-f]{8}$/);
  assert.equal(ev.link, "https://example.test/target");
  assert.equal(ev.image, null);
  assert.equal(ev.editable, false);
  assert.deepEqual(Object.keys(ev).sort(), ["editable", "ev", "image", "link", "selection", "tab", "token"]);
});

test("a right-click on an image in a link has both addresses; on a field it is editable", async (t) => {
  const { site, rec, go, click, menus } = await setup(t);
  await go("/menu.html");
  await click("#img", "right");
  const img = await rec.waitFor((e) => e.ev === "menu");
  assert.equal(img.link, site.url("/b.html"));
  assert.equal(img.image, site.url("/missing.png"));
  await click("#field", "right");
  await rec.waitFor(() => menus().length === 2);
  const field = menus()[1];
  assert.equal(field.editable, true);
  assert.equal(field.link, null);
  assert.notEqual(field.token, img.token);
});

test("a page that shows its own menu, from an element or a later window listener, gets none of ours", async (t) => {
  const { rec, go, click, menus } = await setup(t);
  await go("/menu.html");
  await click("#own", "right");
  await click("#later", "right");
  await sleep(200);
  // Then one the page leaves to the browser: anything from the two before would have come first.
  await click("#link", "right");
  await rec.waitFor((e) => e.ev === "menu");
  await sleep(100);
  assert.deepEqual(menus().map((e) => e.link), ["https://example.test/target"]);
});

test("no menu for a page that is not shown, or a left click; a bad payload is logged once, without its content", async (t) => {
  const { page, go, click, evalIn, menus, logs } = await setup(t);
  await go("/menu.html");
  await click("#link");
  await page.detach();
  await evalIn(`__herdrWebMenu(JSON.stringify({ link: "https://hidden.test/" }))`);
  await sleep(200);
  assert.deepEqual(menus(), []);
  for (const bad of ["not json", "null", "[]"]) await evalIn(`__herdrWebMenu(${JSON.stringify(bad)}); __herdrWebClip(${JSON.stringify(bad)})`);
  await evalIn(`__herdrWebClip(JSON.stringify({ text: "" }))`);
  await sleep(200);
  const bad = logs.filter((m) => m.includes("bad payload"));
  assert.deepEqual(bad.sort(), ["clip: ignored a bad payload from the page", "menu: ignored a bad payload from the page"]);
});
