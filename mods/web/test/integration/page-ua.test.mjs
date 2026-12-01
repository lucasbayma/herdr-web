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

// The fixture pages report what each context's navigator says (test/fixtures/site/ua.js). A page on
// 127.0.0.1 that embeds localhost (or the reverse) gets an out-of-process iframe: its own target.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const headless = (brands) => (brands ?? []).some((b) => /Headless/.test(b.brand));

async function setup(t) {
  const browser = await withChrome(t);
  const site = await startSite(t);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-frames-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const frames = createFrameStore({ dir, prefix: "mods/web/.frames" });
  const logs = [];
  const page = await openPage(browser, { tab: "t1", frames, log: (m) => logs.push(m) });
  t.after(() => page.close());
  const evaluate = async (expression) =>
    (await browser.send("Runtime.evaluate", { expression, returnByValue: true }, page.sessionId)).result?.value;
  // The report `who` sent, waiting for it.
  const report = async (who, ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
      const r = site.requests.find((q) => q.path === "/ua-report" && q.query.who === who);
      if (r) return { ...r.query, brands: JSON.parse(r.query.brands) };
      if (Date.now() > end) {
        const seen = site.requests.filter((q) => q.path === "/ua-report").map((q) => q.query.who);
        throw new Error(`no "${who}" report within ${ms}ms (reports: ${seen.join(", ") || "none"}; log: ${logs.join(" | ") || "empty"})`);
      }
      await sleep(50);
    }
  };
  return { browser, site, page, logs, evaluate, report };
}

// `child` reports the page's own user agent and brands: no HeadlessChrome anywhere.
function sameAsPage(child, top, what) {
  assert.doesNotMatch(top.ua, /HeadlessChrome/, "the page's own user agent");
  assert.ok(!headless(top.brands), `the page's own brands: ${JSON.stringify(top.brands)}`);
  assert.doesNotMatch(child.ua, /HeadlessChrome/, `${what}: user agent`);
  assert.equal(child.ua, top.ua, `${what}: the page's user agent`);
  assert.ok(Array.isArray(child.brands) && child.brands.length > 0, `${what}: brands ${JSON.stringify(child.brands)}`);
  assert.ok(!headless(child.brands), `${what}: brands ${JSON.stringify(child.brands)}`);
  assert.deepEqual(child.brands, top.brands, `${what}: the page's brands`);
}

test("navigator.webdriver is false, as in a person's Chrome", async (t) => {
  const { site, page, evaluate, report } = await setup(t);
  await page.navigate(site.url("/oopif.html"));
  const top = await report("top");
  assert.equal(top.webdriver, "false", "the main frame");
  assert.equal(await evaluate("navigator.webdriver"), false);
  assert.equal((await report("frame")).webdriver, "false", "a cross-site iframe");
});

test("a cross-site iframe sees the page's user agent and brands, not HeadlessChrome", async (t) => {
  const { browser, site, page, report } = await setup(t);
  await page.navigate(site.url("/oopif.html"));
  const [top, frame] = [await report("top"), await report("frame")];
  const { targetInfos } = await browser.send("Target.getTargets");
  assert.ok(targetInfos.some((i) => i.type === "iframe" && i.url.startsWith("http://localhost:")), "the iframe is out of process");
  sameAsPage(frame, top, "the cross-site iframe");
});

test("a cross-site iframe inside a cross-site iframe loads and sees the same user agent", async (t) => {
  const { site, page, report } = await setup(t);
  await page.navigate(site.url("/oopif-nested.html"));
  const top = await report("top");
  sameAsPage(await report("mid"), top, "the cross-site iframe");
  sameAsPage(await report("leaf"), top, "the iframe inside it");
});

test("a dedicated worker sees the page's user agent", async (t) => {
  const { site, page, report } = await setup(t);
  await page.navigate(site.url("/worker.html"));
  sameAsPage(await report("worker"), await report("top"), "the worker");
});

test("a page with a cross-site iframe finishes loading: the iframe's load reaches the page", async (t) => {
  const { site, page, evaluate } = await setup(t);
  const rec = recorder();
  await page.attach(rec.emit, { width: 800, height: 600, dpr: 1 });
  const loaded = rec.waitFor((e) => e.ev === "state" && e.url === site.url("/oopif.html") && e.loading === false, 8000);
  await page.navigate(site.url("/oopif.html"));
  await loaded;
  assert.deepEqual(await evaluate("[document.readyState, window.frameLoaded === true]"), ["complete", true]);
});

test("an iframe in a login popup sees the overridden user agent", async (t) => {
  const { site, page, evaluate, report } = await setup(t);
  const rec = recorder();
  await page.attach(rec.emit, { width: 800, height: 600, dpr: 1 });
  const loaded = rec.waitFor((e) => e.ev === "state" && e.url === site.url("/popup-oopif.html") && e.loading === false);
  await page.navigate(site.url("/popup-oopif.html"));
  await loaded;
  const m = { op: "mouse", x: 50, y: 25, button: "left", buttons: 1, clickCount: 1, modifiers: 0 };
  await page.input({ ...m, type: "mousePressed" });
  await page.input({ ...m, type: "mouseReleased", buttons: 0 });
  await rec.waitFor((e) => e.ev === "state" && e.popup === true && e.url === site.url("/oopif.html"));
  const top = await report("top"); // the popup's own main frame
  assert.equal(top.ua, await evaluate("navigator.userAgent"), "the popup has the page's user agent");
  sameAsPage(await report("frame"), top, "the popup's cross-site iframe");
});
