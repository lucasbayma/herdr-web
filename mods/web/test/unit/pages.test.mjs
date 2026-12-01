import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createPages, pickEvictions } from "../../daemon/pages.mjs";

const P = (tab, lastSeen, extra = {}) => ({ tab, lastSeen, shown: false, audible: false, ...extra });

test("pickEvictions: idle first, then least recently seen; never shown or audible", () => {
  const now = 10_000_000;
  assert.deepEqual(pickEvictions([P("a", now - 1_800_000), P("b", now)], { now }), ["a"]);
  const seven = [1, 2, 3, 4, 5, 6, 7].map((i) => P(`t${i}`, now - i * 1000));
  assert.deepEqual(pickEvictions(seven, { now }), ["t7"]);
  seven[6].shown = true; assert.deepEqual(pickEvictions(seven, { now }), ["t6"]);
  seven[5].audible = true; assert.deepEqual(pickEvictions(seven, { now }), ["t5"]);
});

test("pickEvictions: an idle page that is shown or audible stays", () => {
  const now = 10_000_000;
  const old = now - 5_000_000;
  assert.deepEqual(pickEvictions([P("a", old, { shown: true }), P("b", old, { audible: true }), P("c", old)], { now }), ["c"]);
});

test("pickEvictions: idle pages count toward the cap before the least recently seen go", () => {
  const now = 10_000_000;
  const pages = [P("idle", now - 2_000_000), P("x", now - 3000), P("y", now - 2000), P("z", now - 1000)];
  assert.deepEqual(pickEvictions(pages, { now, max: 2 }), ["idle", "x"]);
  assert.deepEqual(pickEvictions(pages, { now, max: 6 }), ["idle"]);
  assert.deepEqual(pickEvictions(pages, { now, max: 2, idleMs: 2500 }), ["idle", "x"]);
  assert.deepEqual(pickEvictions([], { now }), []);
});

// A Chrome that answers every call: enough for openPage and createDownloads.
function fakeChrome() {
  const sent = [];
  let n = 0;
  const browser = {
    dead: false,
    on: () => () => {},
    send(method, params, sessionId) {
      sent.push({ method, params, sessionId });
      if (method === "Target.createTarget") return Promise.resolve({ targetId: `T${++n}` });
      if (method === "Target.attachToTarget") return Promise.resolve({ sessionId: `S${n}` });
      if (method === "Browser.getWindowForTarget") return Promise.resolve({ windowId: 1 });
      return Promise.resolve({});
    },
  };
  const browserCtl = { dpr: 1, ensure: async () => browser, on: () => () => {}, setHooks() {}, pageCount() {}, restart: async () => {} };
  return { sent, browserCtl };
}

async function fakePages(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-pages-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { sent, browserCtl } = fakeChrome();
  const frames = { async write() { return "p"; }, async drop() {} };
  const pages = createPages({ browserCtl, frames, downloadsDir: path.join(root, "dl"), tmpDir: path.join(root, "tmp") });
  t.after(() => pages.close());
  return { sent, pages };
}

test("an op that joins a page being opened still does its own work, on that one page", async (t) => {
  const { sent, pages } = await fakePages(t);
  const conn = { emit() {} };
  await Promise.all([
    pages.show(conn, { tab: "A", width: 800, height: 600, dpr: 1, url: "http://x.test/first" }),
    pages.nav({ tab: "A", url: "http://x.test/second" }),
  ]);
  // The blank parking tab (daemon/front.mjs, created with `background`) is not a page of the tab.
  assert.equal(sent.filter((m) => m.method === "Target.createTarget" && !m.params.background).length, 1, "one page for the tab");
  const navs = sent.filter((m) => m.method === "Page.navigate" && /^http/.test(m.params.url)).map((m) => m.params.url);
  assert.deepEqual(navs, ["http://x.test/first", "http://x.test/second"]);
});

// fakeChrome, plus the events it fires: fire(event, params, sessionId) reaches every listener.
function eventChrome() {
  const { sent, browserCtl } = fakeChrome();
  const listeners = new Map();
  const browser = { dead: false, send: (m, p, s) => sent.push({ method: m, params: p, sessionId: s }) && Promise.resolve(m === "Target.createTarget" ? { targetId: "T1" } : m === "Target.attachToTarget" ? { sessionId: "S1" } : {}) };
  browser.on = (event, fn) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return () => listeners.get(event).delete(fn);
  };
  const fire = (event, params, sessionId) => { for (const fn of listeners.get(event) ?? []) fn(params, sessionId); };
  const restarts = [];
  Object.assign(browserCtl, { ensure: async () => browser, restart: async (reason, dpr) => { restarts.push([reason, dpr]); } });
  return { sent, browserCtl, fire, restarts };
}

// The start of a PNG: enough for imageDims.
function pngHead(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

test("a scale tried in place passes its check with a frame within 1 px: Chrome is not restarted", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "web-test-pages-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { browserCtl, fire, restarts } = eventChrome();
  const logs = [];
  let n = 0;
  const frames = { async write() { return `p${++n}`; }, async drop() {} };
  const pages = createPages({ browserCtl, frames, log: (m) => logs.push(m), downloadsDir: path.join(root, "dl"), tmpDir: path.join(root, "tmp") });
  t.after(() => pages.close());
  await pages.show({ emit() {} }, { tab: "A", width: 368, height: 833, dpr: 1.2 }); // Chrome runs at 1
  // What Chrome says at zoom 1.2: 368.333x833.333 CSS px, 442x1000 pixels.
  fire("Page.screencastFrame", { sessionId: 1, data: pngHead(442, 1000).toString("base64"), metadata: { deviceWidth: 368.3333, deviceHeight: 833.3333, scrollOffsetY: 0 } }, "S1");
  for (let i = 0; i < 50 && !logs.some((m) => m.startsWith("scale")); i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(logs.filter((m) => m.startsWith("scale")), ["scale 1.2: applied in place"]);
  assert.deepEqual(restarts, []);
});
