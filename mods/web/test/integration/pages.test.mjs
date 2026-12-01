import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createBrowser } from "../../daemon/browser.mjs";
import { createPages } from "../../daemon/pages.mjs";
import { createFrameStore, imageDims } from "../../daemon/frames.mjs";
import { fakeChromeRoot } from "../helpers/chrome-root.mjs";
import { recorder } from "../helpers/events.mjs";
import { startSite } from "../fixtures/site.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VP = { width: 800, height: 600, dpr: 1 };
const near = (a, b) => Math.abs(a - b) <= 1;
// Resolves true when `p` settles within `ms`, false when it is still pending then.
const within = (p, ms) => Promise.race([Promise.resolve(p).then(() => true, () => true), sleep(ms).then(() => false)]);

async function until(fn, ms = 5000, what = "condition") {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`${what} not met within ${ms}ms`);
    await sleep(50);
  }
}

/**
 * A real Chrome on the fake chromeRoot, a registry over it and one connection whose emit is also
 * a listener (as the server wires a connection that said hello). Chrome stops before the temp dir goes.
 */
async function setup(t, opts = {}) {
  const fake = await fakeChromeRoot(t, { cleanup: false });
  const site = await startSite(t);
  const framesDir = path.join(fake.root, "frames");
  const frames = createFrameStore({ dir: framesDir, prefix: "mods/web/.frames" });
  const logs = [];
  const log = (m) => logs.push(m);
  const browserCtl = createBrowser({ ...fake, log, idleMs: 60_000 });
  const pages = createPages({
    browserCtl, frames, log,
    downloadsDir: path.join(fake.root, "Downloads"),
    tmpDir: path.join(fake.stateDir, "downloads"),
    ...opts,
  });
  t.after(async () => {
    try {
      await pages.close();
      await browserCtl.stop();
    } finally {
      await fs.rm(fake.root, { recursive: true, force: true });
    }
  });
  const rec = recorder();
  const conn = { emit: rec.emit };
  pages.addListener(rec.emit);
  const fileOf = (p) => path.join(framesDir, path.basename(p));
  const infos = async () => (await (await browserCtl.ensure(1)).send("Target.getTargets")).targetInfos.filter((i) => i.type === "page");
  const urls = async () => (await infos()).map((i) => i.url);
  // Chrome closes a target a moment after Target.closeTarget answers.
  const gone = (url) => until(async () => !(await urls()).includes(url), 2000, `${url} closed`);
  // The first event at or after index `from` that matches.
  const after = (from, pred, ms) => rec.waitFor((e) => rec.events.indexOf(e) >= from && pred(e), ms);
  const loaded = (tab, url) => (e) => e.ev === "state" && e.tab === tab && e.url === url && !e.loading;
  // The first cast frame for `tab` at or after index `from` with sharp pixels at `dpr` and the CSS
  // size, each within 1 px (at a fractional scale Chrome says 368.333 for 368).
  const sharp = (from, tab, { width, height, dpr }, ms = 10_000) => until(async () => {
    for (const e of rec.events.slice(from)) {
      if (e.ev !== "frame" || e.tab !== tab || e.still || !near(e.w, width) || !near(e.h, height)) continue;
      const d = await fs.readFile(fileOf(e.path)).then(imageDims, () => null);
      if (d && near(d.w, Math.round(width * dpr)) && near(d.h, Math.round(height * dpr))) return e;
    }
    return null;
  }, ms, `a sharp ${width}x${height}@${dpr} frame`);
  const click = async (tab, x, y) => {
    const m = { op: "mouse", tab, x, y, button: "left", buttons: 1, clickCount: 1, modifiers: 0 };
    await pages.input(conn, { ...m, type: "mousePressed" });
    await pages.input(conn, { ...m, type: "mouseReleased", buttons: 0 });
  };
  return { ...fake, site, browserCtl, pages, rec, conn, logs, sharp, fileOf, infos, urls, gone, after, loaded, click };
}

test("showing B pauses A", async (t) => {
  const { pages, rec, conn, site, browserCtl } = await setup(t);
  const casts = []; // the session of every screencast frame Chrome sends, whoever forwards it
  (await browserCtl.ensure(1)).on("Page.screencastFrame", (_p, sid) => casts.push(sid));
  await pages.focus(conn, { on: true });
  await pages.show(conn, { tab: "A", ...VP, url: site.url("/anim.html") });
  await rec.waitFor((e) => e.ev === "frame" && e.tab === "A");
  const a = casts[0]; // only A streams so far
  assert.ok(a && casts.every((sid) => sid === a));
  await pages.show(conn, { tab: "B", ...VP, url: site.url("/b.html") });
  await sleep(200); // grace for frames already on their way
  const mark = rec.events.length;
  const castMark = casts.length;
  await rec.waitFor((e) => e.ev === "frame" && e.tab === "B");
  await sleep(1000);
  assert.deepEqual(rec.events.slice(mark).filter((e) => e.tab === "A"), [], "A sent events after B was shown");
  // anim.html never stops moving: a cast still running on A's session would show up here.
  assert.equal(casts.slice(castMark).filter((sid) => sid === a).length, 0, "A's screencast was not stopped");
  assert.ok(casts.slice(castMark).some((sid) => sid !== a), "B streams");
});

test("each tab keeps its own page and history", async (t) => {
  const { pages, conn, site, urls } = await setup(t);
  const a = site.url("/a.html");
  const b = site.url("/b.html");
  await pages.nav({ tab: "A", url: a });
  await pages.nav({ tab: "B", url: b });
  await until(async () => { const u = await urls(); return u.includes(a) && u.includes(b); }, 5000, "both pages loaded");
  assert.equal((await pages.show(conn, { tab: "A", ...VP })).url, a);
  const s = await pages.show(conn, { tab: "B", ...VP });
  assert.equal(s.url, b);
  assert.equal(s.canBack, false);
  await pages.back({ tab: "B" });
  await sleep(300);
  assert.equal((await pages.show(conn, { tab: "B", ...VP })).url, b);
  assert.equal((await pages.show(conn, { tab: "A", ...VP })).url, a);
  assert.equal((await urls()).filter((u) => u === a || u === b).length, 2, "one page per tab");
});

test("an evicted page comes back at its URL and scroll", async (t) => {
  const { pages, rec, conn, site, gone, after, loaded } = await setup(t, { max: 1 });
  const tall = site.url("/tall.html");
  await pages.show(conn, { tab: "A", ...VP, url: tall });
  await rec.waitFor(loaded("A", tall));
  await pages.input(conn, { op: "wheel", tab: "A", x: 100, y: 100, dx: 0, dy: 1200, modifiers: 0 });
  await rec.waitFor((e) => e.ev === "frame" && e.tab === "A" && e.sy === 1200, 3000);
  await pages.show(conn, { tab: "B", ...VP, url: site.url("/b.html") });
  await gone(tall); // A was evicted
  const mark = rec.events.length;
  const s = await pages.show(conn, { tab: "A", ...VP });
  assert.equal(s.url, tall);
  await after(mark, (e) => e.ev === "frame" && e.tab === "A" && e.sy === 1200, 2000);
});

test("forget closes the page", async (t) => {
  const { pages, conn, site, urls, gone } = await setup(t);
  const a = site.url("/a.html");
  const b = site.url("/b.html");
  await pages.nav({ tab: "A", url: a });
  await pages.nav({ tab: "B", url: b });
  await until(async () => { const u = await urls(); return u.includes(a) && u.includes(b); }, 5000, "both pages loaded");
  assert.deepEqual(await pages.forget({ tab: "A" }), {});
  await gone(a);
  assert.equal((await urls()).includes(b), true);
  assert.equal((await pages.show(conn, { tab: "A", ...VP })).url, "", "a forgotten tab starts blank");
});

test("forget drops an evicted page's saved state", async (t) => {
  const { pages, rec, conn, site, loaded } = await setup(t, { max: 1 });
  const a = site.url("/a.html");
  await pages.show(conn, { tab: "A", ...VP, url: a });
  await rec.waitFor(loaded("A", a));
  await pages.show(conn, { tab: "B", ...VP, url: site.url("/b.html") }); // evicts A, saving a.html
  await pages.forget({ tab: "A" });
  assert.equal((await pages.show(conn, { tab: "A", ...VP })).url, "");
});

test("pages reopen at their URL after a crash", async (t) => {
  const { pages, rec, conn, site, browserCtl, after, loaded } = await setup(t);
  const a = site.url("/a.html");
  await pages.show(conn, { tab: "A", ...VP, url: a });
  await rec.waitFor(loaded("A", a));
  const { pid } = await browserCtl.ensure(1);
  process.kill(pid, "SIGKILL");
  await rec.waitFor((e) => e.ev === "chrome" && e.state === "restarting" && e.reason === "crash", 5000);
  const mark = rec.events.length;
  const s = await pages.show(conn, { tab: "A", ...VP });
  assert.equal(s.url, a);
  assert.notEqual((await browserCtl.ensure(1)).pid, pid);
  await rec.waitFor((e) => e.ev === "chrome" && e.state === "up");
  await after(mark, loaded("A", a), 5000);
  await after(mark, (e) => e.ev === "frame" && e.tab === "A", 5000);
});

test("a profile switch reloads every page at its URL", async (t) => {
  const { pages, rec, conn, site, browserCtl, urls, after, loaded } = await setup(t);
  const a = site.url("/a.html");
  const b = site.url("/b.html");
  await pages.nav({ tab: "B", url: b });
  await pages.show(conn, { tab: "A", ...VP, url: a });
  await rec.waitFor(loaded("A", a));
  const before = (await browserCtl.ensure(1)).pid;
  const mark = rec.events.length;
  assert.deepEqual(await browserCtl.setProfile("Default"), { restarted: true });
  assert.notEqual((await browserCtl.ensure(1)).pid, before);
  await until(async () => { const u = await urls(); return u.includes(a) && u.includes(b); }, 5000, "both pages reopened");
  const up = await after(mark, (e) => e.ev === "chrome" && e.state === "up", 5000);
  const upAt = rec.events.indexOf(up);
  await after(upAt, loaded("A", a), 5000);
  await after(upAt, (e) => e.ev === "frame" && e.tab === "A", 5000);
  assert.deepEqual(rec.events.slice(mark, upAt).filter((e) => e.ev === "chrome"), [{ ev: "chrome", state: "restarting", reason: "profile" }]);
});

test("an audible page is not evicted", async (t) => {
  const { pages, rec, conn, site, infos, loaded, click } = await setup(t, { max: 1 });
  const audio = site.url("/audio.html");
  await pages.show(conn, { tab: "A", ...VP, url: audio });
  await rec.waitFor(loaded("A", audio));
  await click("A", 50, 25);
  // audio.html titles itself "playing" on the media's playing event.
  await until(async () => (await infos()).some((i) => i.url === audio && i.title === "playing"), 5000, "audio playing");
  await pages.show(conn, { tab: "B", ...VP, url: site.url("/b.html") });
  await sleep(1000); // an evicted target would be gone by now
  // Still the same page, still playing (a reopened one would be "audio" and silent).
  assert.ok((await infos()).some((i) => i.url === audio && i.title === "playing"), "the playing page was evicted");
});

test("an unseen page closes after idleMs", async (t) => {
  const { pages, conn, site, urls } = await setup(t, { idleMs: 500, sweepMs: 100 });
  const a = site.url("/a.html");
  const b = site.url("/b.html");
  await pages.nav({ tab: "A", url: a });
  await pages.show(conn, { tab: "B", ...VP, url: b });
  await until(async () => { const u = await urls(); return u.includes(b) && !u.includes(a); }, 3000, "A swept");
  await sleep(800);
  assert.equal((await urls()).includes(b), true, "the shown page was swept");
  assert.equal((await pages.show(conn, { tab: "A", ...VP })).url, a, "a swept page comes back at its URL");
});

test("downloads still land after a restart", async (t) => {
  const { pages, rec, conn, site, browserCtl, root, after, loaded, click } = await setup(t);
  const dl = site.url("/dl.html");
  await pages.show(conn, { tab: "A", ...VP, url: dl });
  await rec.waitFor(loaded("A", dl));
  const mark = rec.events.length;
  await browserCtl.setProfile("Default");
  await after(mark, loaded("A", dl), 5000);
  await click("A", 50, 25);
  const ev = await after(mark, (e) => e.ev === "download", 5000);
  assert.deepEqual(ev, { ev: "download", name: "file.txt", path: path.join(root, "Downloads", "file.txt"), state: "done" });
});

test("a page opened on a download stays blank, not loading that address", async (t) => {
  const { pages, rec, conn, site } = await setup(t);
  await pages.nav({ tab: "A", url: site.url("/download/file.txt") });
  await rec.waitFor((e) => e.ev === "download" && e.state === "done", 5000);
  const s = await pages.show(conn, { tab: "A", ...VP });
  assert.equal(s.url, "");
  assert.equal(s.loading, false);
});

test("a scale change gives frames at the new physical size", async (t) => {
  const { pages, rec, conn, site, browserCtl, loaded, sharp } = await setup(t);
  const tall = site.url("/tall.html");
  await browserCtl.ensure(1);
  await pages.show(conn, { tab: "A", ...VP, url: tall });
  await rec.waitFor(loaded("A", tall));
  await rec.waitFor((e) => e.ev === "frame" && e.tab === "A");
  const mark = rec.events.length;
  const hi = { width: 800, height: 600, dpr: 2 };
  await pages.show(conn, { tab: "A", ...hi });
  await sharp(mark, "A", hi); // 1600x1200 pixels, 800x600 CSS
  const restarted = rec.events.slice(mark).some((e) => e.ev === "chrome" && e.state === "restarting" && e.reason === "scale");
  t.diagnostic(`scale 1 -> 2 took the ${restarted ? "restart" : "in-place"} path (Chrome dpr now ${browserCtl.dpr})`);
});

test("a scale check cut short by hide is armed again on the next show", async (t) => {
  const { pages, rec, conn, site, browserCtl, loaded, logs, sharp } = await setup(t);
  const tall = site.url("/tall.html");
  await browserCtl.ensure(1);
  await pages.show(conn, { tab: "A", ...VP, url: tall });
  await rec.waitFor(loaded("A", tall));
  await rec.waitFor((e) => e.ev === "frame" && e.tab === "A");
  const hi = { width: 800, height: 600, dpr: 2 };
  await pages.show(conn, { tab: "A", ...hi });
  await pages.hide(conn); // before the first frame at the new scale
  await sleep(500);
  assert.deepEqual(logs.filter((m) => m.startsWith("scale")), [], "the check was not cut short");
  const mark = rec.events.length;
  await pages.show(conn, { tab: "A", ...hi });
  await sharp(mark, "A", hi); // a static page: without a new check, only the stale cast frame comes
});

test("a zoom change to a fractional scale ends in sharp frames at the panel's size", async (t) => {
  const { pages, rec, conn, site, browserCtl, loaded, sharp } = await setup(t);
  const tall = site.url("/tall.html");
  await browserCtl.ensure(1);
  await pages.show(conn, { tab: "A", width: 368, height: 833, dpr: 1, url: tall });
  await rec.waitFor(loaded("A", tall));
  await sharp(0, "A", { width: 368, height: 833, dpr: 1 });
  const mark = rec.events.length;
  const zoomed = { width: 368, height: 833, dpr: 1.2 }; // A typical panel at zoom 1.2 on a 1x screen
  await pages.show(conn, { tab: "A", ...zoomed });
  await sharp(mark, "A", zoomed); // 442x1000 pixels, 368x833 CSS (Chrome says 368.333x833.333)
  // Chrome's screencast keeps casting at its own scale under an in-place scale override (measured:
  // 368 px frames while the page renders at 1.2), so this takes the restart.
  const restarted = rec.events.slice(mark).some((e) => e.ev === "chrome" && e.state === "restarting" && e.reason === "scale");
  t.diagnostic(`scale 1 -> 1.2 took the ${restarted ? "restart" : "in-place"} path (Chrome dpr now ${browserCtl.dpr})`);
});

test("a beforeunload dialog never holds up nav or a resize: Leave goes, Stay stays", async (t) => {
  const { pages, rec, conn, site, infos, loaded, click, after } = await setup(t);
  const draft = site.url("/beforeunload.html");
  const a = site.url("/a.html");
  for (const [tab, accept] of [["A", true], ["B", false]]) {
    await pages.show(conn, { tab, ...VP, url: draft });
    await rec.waitFor(loaded(tab, draft));
    // A real click and typing: the user activation a beforeunload dialog needs.
    await click(tab, 50, 20);
    await pages.input(conn, { op: "text", tab, text: "rascunho" });
    await until(async () => (await infos()).some((i) => i.url === draft && i.title === "typed"), 3000, "the draft typed");
    const mark = rec.events.length;
    const nav = pages.nav({ tab, url: a });
    const navQuick = await within(nav, 1000);
    const dialog = await after(mark, (e) => e.ev === "dialog" && e.tab === tab, 3000);
    // The panel keeps sending shows (a resize here) while the dialog waits for the person.
    const resizeQuick = await within(pages.show(conn, { tab, ...VP, width: 700 }), 2500);
    await pages.dialog({ tab, accept });
    await nav;
    assert.ok(navQuick, `nav resolved within 1 s (${tab})`);
    assert.ok(resizeQuick, `a resize resolved while the dialog was up (${tab})`);
    assert.equal(dialog.type, "beforeunload");
    if (accept) {
      await after(mark, loaded(tab, a), 5000);
    } else {
      await sleep(1000);
      assert.equal((await pages.show(conn, { tab, ...VP, width: 700 })).url, draft, "Stay keeps the page");
      assert.ok(!rec.events.slice(mark).some(loaded(tab, a)), "Stay did not navigate");
    }
  }
});

test("show with nav opens the link now: an evicted page skips its saved address, a live one navigates", async (t) => {
  const { pages, rec, conn, site, gone, after, loaded } = await setup(t, { max: 1 });
  const a = site.url("/a.html");
  const link = site.url("/title.html");
  const next = site.url("/tall.html");
  await pages.show(conn, { tab: "A", ...VP, url: a });
  await rec.waitFor(loaded("A", a));
  await pages.show(conn, { tab: "B", ...VP, url: site.url("/b.html") }); // evicts A, saving a.html
  await gone(a);
  const asked = site.requests.length;
  let mark = rec.events.length;
  const s = await pages.show(conn, { tab: "A", ...VP, url: link, nav: true });
  assert.equal(s.url, link);
  await after(mark, loaded("A", link), 5000);
  assert.deepEqual(site.requests.slice(asked).map((r) => r.path).filter((p) => p === "/a.html"), [], "the saved address was not loaded");
  // Live: the link loads in the page.
  mark = rec.events.length;
  await pages.show(conn, { tab: "A", ...VP, width: 700, url: next, nav: true });
  await after(mark, loaded("A", next), 5000);
  // Without nav, a url only seeds a page that has none: the live page stays.
  await pages.show(conn, { tab: "A", ...VP, url: a });
  await sleep(500);
  assert.equal((await pages.show(conn, { tab: "A", ...VP })).url, next);
});
