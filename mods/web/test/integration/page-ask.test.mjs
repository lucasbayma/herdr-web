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
  const page = await openPage(browser, { tab: "t1", frames, log: () => {} });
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
  const click = async (selector) => {
    const [x, y] = await evalIn(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
    const m = { op: "mouse", x, y, button: "left", buttons: 1, clickCount: 1, modifiers: 0 };
    await page.input({ ...m, type: "mousePressed" });
    await page.input({ ...m, type: "mouseReleased", buttons: 0 });
  };
  const title = () => evalIn("document.title");
  const titleIs = (v) => poll(title, (x) => x === v);
  return { browser, site, page, rec, evalIn, go, click, titleIs };
}

test("confirm and prompt wait for the answer", async (t) => {
  const { page, rec, go, click, titleIs } = await setup(t);
  await go("/dialogs.html");

  await click("#confirm");
  const c = await rec.waitFor((e) => e.ev === "dialog" && e.type === "confirm");
  assert.equal(c.tab, "t1");
  assert.equal(c.message, "Continuar?");
  await page.answerDialog({ accept: false });
  assert.equal(await titleIs("confirm:false"), "confirm:false");

  await click("#prompt");
  const p = await rec.waitFor((e) => e.ev === "dialog" && e.type === "prompt");
  assert.equal(p.defaultPrompt, "x");
  await page.answerDialog({ accept: true, text: "oi" });
  assert.equal(await titleIs("prompt:oi"), "prompt:oi");

  await click("#alert");
  await rec.waitFor((e) => e.ev === "dialog" && e.type === "alert");
  await page.answerDialog({ accept: true });
  assert.equal(await titleIs("alert:done"), "alert:done");

  await page.answerDialog({ accept: true }); // nothing pending: a no-op
});

test("a dialog from a page not shown arrives when it is shown", async (t) => {
  const { page, go, evalIn } = await setup(t);
  await go("/title.html");
  await page.detach();
  await evalIn(`setTimeout(() => alert("tarde"), 0)`);
  await sleep(300);
  const rec2 = recorder();
  await page.attach(rec2.emit, { width: 800, height: 600, dpr: 1 });
  const first = await rec2.waitFor((e) => e.ev !== "frame");
  assert.equal(first.ev, "dialog");
  assert.equal(first.message, "tarde");
  assert.equal(first.type, "alert");
  await page.answerDialog({ accept: true });
});

test("clicking a select asks the mod and applies the choice", async (t) => {
  const { page, rec, go, click, titleIs } = await setup(t);
  await go("/select.html");
  await click("#s");
  const ev = await rec.waitFor((e) => e.ev === "select");
  assert.equal(ev.tab, "t1");
  assert.match(ev.token, /^[0-9a-f]{8}$/);
  assert.deepEqual(ev.options.map((o) => o.label), ["A", "B", "C"]);
  assert.equal(ev.selected, 0);
  assert.ok(ev.rect.w > 0);
  await page.chooseOption({ token: "deadbeef", index: 1 }); // unknown token: no-op
  await page.chooseOption({ token: ev.token, index: 2 });
  assert.equal(await titleIs("change:C"), "change:C");
});

test("index -1 leaves the select unchanged", async (t) => {
  const { page, rec, go, click, evalIn } = await setup(t);
  await go("/select.html");
  await click("#s");
  const ev = await rec.waitFor((e) => e.ev === "select");
  await page.chooseOption({ token: ev.token, index: -1 });
  await sleep(200);
  assert.equal(await evalIn("document.querySelector('#s').value"), "A");
  assert.equal(await evalIn("document.title"), "select");
});

test("a file input asks the mod and takes the picked file", async (t) => {
  const { page, rec, go, click, titleIs } = await setup(t);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-upload-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, "x.txt");
  await fs.writeFile(file, "oi");
  await go("/upload.html");
  await click("#f");
  const ev = await rec.waitFor((e) => e.ev === "filechooser");
  assert.equal(ev.tab, "t1");
  assert.equal(ev.multiple, false);
  assert.match(ev.token, /^[0-9a-f]{8}$/);
  await assert.rejects(page.setFiles({ token: ev.token, paths: ["x.txt"] }), { code: "bad_request" });
  await page.setFiles({ token: "deadbeef", paths: [file] }); // unknown token: no-op
  await page.setFiles({ token: ev.token, paths: [file] });
  assert.equal(await titleIs("x.txt"), "x.txt");
});

test("an empty file list cancels the chooser", async (t) => {
  const { page, rec, go, click, evalIn } = await setup(t);
  await go("/upload.html");
  await click("#f");
  const ev = await rec.waitFor((e) => e.ev === "filechooser");
  await page.setFiles({ token: ev.token, paths: [] });
  assert.equal(await evalIn("document.querySelector('#f').files.length"), 0);
});

test("a hostile binding payload is ignored and capped", async (t) => {
  const { page, rec, go, evalIn } = await setup(t);
  await go("/select.html");
  await evalIn(`__herdrWebSelect("not json")`);
  await evalIn(`__herdrWebSelect("null")`);
  await evalIn(`__herdrWebSelect(JSON.stringify({options: "x"}))`);
  await evalIn(`__herdrWebSelect(JSON.stringify({options: Array.from({length: 900}, () => ({label: "y".repeat(500), disabled: 1})), selected: 0, rect: {x: 1, y: 2, w: 3, h: 4}}))`);
  const ev = await rec.waitFor((e) => e.ev === "select");
  assert.equal(rec.events.filter((e) => e.ev === "select").length, 1);
  assert.equal(ev.options.length, 500);
  assert.equal(ev.options[0].label.length, 200);
  assert.equal(ev.options[0].disabled, true);
  assert.ok(page.state());
});
