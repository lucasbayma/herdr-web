import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { withChrome } from "../helpers/chrome.mjs";
import { recorder } from "../helpers/events.mjs";
import { startSite } from "../fixtures/site.mjs";
import { openPage } from "../../daemon/page.mjs";
import { createFrameStore, imageDims } from "../../daemon/frames.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hasPath = (p) => (e) => e.ev === "frame" && !!e.path && p(e);
// A typical panel: 368 px wide at zoom 1.2 on a 1x screen. Headless Chrome keeps a window at least
// 500 CSS px wide, so only a metrics override gets the page this narrow.
const PANEL = { width: 368, height: 833, dpr: 1.2 };
const near = (a, b) => Math.abs(a - b) <= 1;

async function setup(t, { dpr = 2 } = {}) {
  const browser = await withChrome(t, { dpr });
  const site = await startSite(t);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-frames-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const frames = createFrameStore({ dir, prefix: "mods/web/.frames" });
  const page = await openPage(browser, { tab: "t1", frames, log: () => {} });
  t.after(() => page.close());
  const rec = recorder();
  const fileOf = (p) => path.join(dir, path.basename(p));
  const goto = async (p) => {
    await browser.send("Page.navigate", { url: site.url(p) }, page.sessionId);
    await sleep(300);
  };
  return { browser, site, dir, page, rec, fileOf, goto };
}

test("a shown page streams JPEG frames at the physical size", async (t) => {
  const { page, rec, fileOf, goto } = await setup(t);
  await goto("/tall.html");
  await page.attach(rec.emit, { width: 800, height: 600, dpr: 2 });
  const frame = await rec.waitFor(hasPath((e) => !e.still));
  assert.equal(frame.tab, "t1");
  assert.equal(frame.w, 800);
  assert.equal(frame.h, 600);
  assert.match(frame.path, /^mods\/web\/\.frames\/[0-9a-f]{12}-\d+\.jpg$/);
  assert.deepEqual(imageDims(await fs.readFile(fileOf(frame.path))), { w: 1600, h: 1200 });
  assert.equal((await fs.stat(fileOf(frame.path))).mode & 0o777, 0o600);
});

test("a PNG still lands after motion stops, and its echo is not delivered", async (t) => {
  const { page, rec, fileOf, goto } = await setup(t);
  await goto("/tall.html");
  await page.attach(rec.emit, { width: 800, height: 600, dpr: 2 });
  const still = await rec.waitFor((e) => e.ev === "frame" && e.still, 1500);
  assert.match(still.path, /\.png$/);
  assert.deepEqual(imageDims(await fs.readFile(fileOf(still.path))), { w: 1600, h: 1200 });
  const castsBefore = rec.events.filter((e) => !e.still);
  const lastCast = await fs.readFile(fileOf(castsBefore.at(-1).path));
  const mark = rec.events.length;
  await sleep(500);
  for (const e of rec.events.slice(mark)) {
    if (e.still) continue;
    assert.notDeepEqual(await fs.readFile(fileOf(e.path)), lastCast, "an echo cast frame was delivered");
  }
});

test("at the panel's real size the page is 368 CSS px wide, and casts and stills are 442x1000 pixels", async (t) => {
  const { browser, page, rec, fileOf, goto } = await setup(t, { dpr: PANEL.dpr });
  await goto("/tall.html");
  await page.attach(rec.emit, PANEL);
  const still = await rec.waitFor((e) => e.ev === "frame" && e.still, 3000);
  const cast = rec.events.filter((e) => e.ev === "frame" && !e.still).at(-1);
  const { result } = await browser.send("Runtime.evaluate", { expression: "[innerWidth, innerHeight]", returnByValue: true }, page.sessionId);
  assert.deepEqual(result.value, [368, 833], "innerWidth, innerHeight");
  for (const f of [cast, still]) {
    const kind = f.still ? "still" : "cast";
    assert.ok(near(f.w, 368) && near(f.h, 833), `${kind} CSS size ${f.w}x${f.h}`);
    const d = imageDims(await fs.readFile(fileOf(f.path)));
    assert.ok(near(d.w, 442) && near(d.h, 1000), `${kind} pixels ${d.w}x${d.h}`);
  }
});

for (const vp of [{ width: 700, height: 900, dpr: 1.2 }, PANEL]) {
  test(`at ${vp.width}x${vp.height} @ ${vp.dpr} a cast is never smaller than the still, and w, h are image px / dpr`, async (t) => {
    const { page, rec, fileOf, goto } = await setup(t, { dpr: vp.dpr });
    await goto("/tall.html");
    await page.attach(rec.emit, vp);
    const still = await rec.waitFor((e) => e.ev === "frame" && e.still, 3000);
    const cast = rec.events.slice(0, rec.events.indexOf(still)).filter((e) => e.ev === "frame" && !e.still).at(-1);
    const sd = imageDims(await fs.readFile(fileOf(still.path)));
    const cd = imageDims(await fs.readFile(fileOf(cast.path)));
    assert.ok(cd.w >= sd.w && cd.h >= sd.h, `cast ${cd.w}x${cd.h} vs still ${sd.w}x${sd.h}`);
    for (const [f, d] of [[cast, cd], [still, sd]]) {
      assert.ok(Math.abs(f.w * vp.dpr - d.w) < 0.01 && Math.abs(f.h * vp.dpr - d.h) < 0.01, `${f.still ? "still" : "cast"} ${f.w}x${f.h} for ${d.w}x${d.h} px`);
    }
    assert.ok(near(cast.w, still.w) && near(cast.h, still.h), "one stack in the mod");
  });
}

test("detach stops frames", async (t) => {
  const { page, rec, goto } = await setup(t);
  await goto("/anim.html");
  await page.setFocus(true);
  await page.attach(rec.emit, { width: 800, height: 600, dpr: 2 });
  await rec.waitFor(hasPath(() => true));
  await page.detach();
  await sleep(200);
  const n = rec.events.length;
  await sleep(1000);
  assert.equal(rec.events.length, n);
});

test("resize changes the frame size", async (t) => {
  const { page, rec, fileOf, goto } = await setup(t);
  await goto("/tall.html");
  await page.attach(rec.emit, { width: 800, height: 600, dpr: 2 });
  await rec.waitFor(hasPath((e) => e.w === 800));
  await page.resize({ width: 600, height: 400, dpr: 2 });
  const frame = await rec.waitFor(hasPath((e) => e.w === 600 && e.h === 400));
  assert.deepEqual(imageDims(await fs.readFile(fileOf(frame.path))), { w: 1200, h: 800 });
});

test("unfocused and idle, an animated page slows to about 10 fps", async (t) => {
  const { page, rec, goto } = await setup(t, { dpr: 1 });
  await goto("/anim.html");
  await page.setFocus(false);
  await page.attach(rec.emit, { width: 800, height: 600, dpr: 1 });
  await rec.waitFor(hasPath(() => true));
  await sleep(1200); // past the 1000 ms no-input window
  let mark = rec.events.length;
  await sleep(2000);
  const slow = rec.events.slice(mark).filter((e) => !e.still).length;
  console.log(`# slow-rate cast frames in 2000 ms: ${slow}`);
  assert.ok(slow <= 22, `unfocused: ${slow} frames in 2 s`);

  await page.setFocus(true);
  await sleep(300);
  mark = rec.events.length;
  await sleep(2000);
  const fast = rec.events.slice(mark).filter((e) => !e.still).length;
  console.log(`# focused cast frames in 2000 ms: ${fast}`);
  assert.ok(fast >= 25, `focused: ${fast} frames in 2 s`);
});

test("the user agent says Chrome, not HeadlessChrome", async (t) => {
  const { browser, page, goto } = await setup(t);
  await goto("/tall.html");
  const { result } = await browser.send("Runtime.evaluate", { expression: "navigator.userAgent", returnByValue: true }, page.sessionId);
  assert.match(result.value, /Chrome\//);
  assert.doesNotMatch(result.value, /Headless/);
  const hints = await browser.send("Runtime.evaluate", { expression: "JSON.stringify(navigator.userAgentData.brands)", returnByValue: true }, page.sessionId);
  assert.doesNotMatch(hints.result.value, /Headless/);
});
